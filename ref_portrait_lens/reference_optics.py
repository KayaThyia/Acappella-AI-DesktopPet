# SPDX-License-Identifier: GPL-3.0-or-later
"""Transfer an approved optical setup in units of this model's eye spacing."""
from functools import lru_cache
from pathlib import Path
import hashlib
import json
import math
import numpy as np
from mathutils import Matrix
from .proportions import REFERENCE_ASPECT
from .binding import belongs_to


def matches_authored_mesh(context, rig):
    """Permit the sculpted preset only on its measured rest face, even after renaming."""
    signature = '6752970f104bcdefe453a6ec7f27c36f064286839dba287075d8719a7fd74516'
    for obj in context.scene.objects:
        if obj.type != 'MESH' or obj.hide_render or not belongs_to(obj, rig):
            continue
        mesh = obj.data
        if (len(mesh.vertices), len(mesh.polygons)) != (2679, 4776):
            continue
        vertices = np.empty(3 * len(mesh.vertices), dtype=np.float32)
        mesh.vertices.foreach_get('co', vertices)
        points = vertices.astype(np.float64).reshape(-1, 3)
        points -= points.mean(axis=0)
        width = np.ptp(points, axis=0).max()
        if width > 0:
            quantized = np.rint(points / width * 100000).astype('<i4')
            if hashlib.sha256(quantized.tobytes()).hexdigest() == signature:
                return True
    return False

@lru_cache(maxsize=1)
def reference():
    return json.loads(Path(__file__).with_name('profile.json').read_text('utf8'))

def orbit(yaw,pitch):
    y,p=np.radians([yaw,pitch])
    cy,sy,cp,sp=np.cos(y),np.sin(y),np.cos(p),np.sin(p)
    return np.array([[cy,sy*sp,-sy*cp],[0,cp,sp],[sy,-cy*sp,cy*cp]])

def decompose():
    ref=reference()
    pos=np.array(ref['camera_local'])
    radius=np.linalg.norm(pos)
    yaw=np.degrees(np.arctan2(-pos[0],pos[2]))
    pitch=np.degrees(np.arcsin(pos[1]/radius))
    rotation=orbit(yaw,pitch).T@np.array(ref['rotation'])
    return yaw,pitch,radius,rotation


def visibility_probes(cloud):
    """One front-surface sample per occupied iris cell, weighted toward the pupil."""
    lo, hi = np.quantile(cloud[:, :2], [.02, .98], axis=0)
    xy = (cloud[:, :2] - lo) / np.maximum(hi-lo, 1.e-8)
    grid = np.clip((xy*5).astype(int), 0, 4)
    cells = grid[:,0] + 5*grid[:,1]
    points, weights = [], []
    for cell in np.unique(cells):
        ids = np.flatnonzero(cells == cell)
        center = (np.array([cell % 5, cell // 5]) + .5) / 5.
        # Tie-break in favor of the visible surface at coincident projected points.
        distance = np.sum((xy[ids] - center)**2, axis=1)
        nearest = ids[distance <= distance.min()+1.e-9]
        points.append(cloud[nearest[np.argmax(cloud[nearest,2])]])
        weights.append(np.exp(-3.*np.sum((center-.5)**2)))
    weights = np.asarray(weights)
    return np.asarray(points), weights / weights.sum()

def fit(prepared,side,aspect,authored=False):
    samples,blockers=prepared
    groups=[g*[side,1,1] for g in samples]
    if side<0:groups[0],groups[1]=groups[1],groups[0]
    ref=reference()
    goal=np.vstack([e[0] for e in ref['eyes']]+ref['lower'])
    metric=np.array([1.,1/REFERENCE_ASPECT])
    goal*=metric
    spans=np.stack([e[1] for e in ref['eyes']])*metric
    weights=np.array([2.,2.,1.8,.8,.65])[:,None]
    yaw0,pitch0,r0,rot0=decompose()
    xyz=[];counts=[]
    for group in groups[:2]:
        # Extract boundary support without making the answer depend on tessellation.
        angles=np.linspace(0,2*np.pi,36,endpoint=False)
        lo,hi=np.quantile(group,[.004,.996],axis=0)
        cloud=np.clip(group,lo,hi)
        axes=np.vstack([np.c_[np.cos(angles),np.sin(angles),np.full(36,z)] for z in (-.6,0,.6)])
        support=cloud[np.unique((cloud@axes.T).argmax(axis=0))]
        xyz.append(support);counts.append(len(support))
    xyz=np.vstack([*xyz,*groups[2:]])
    p0=np.array(ref['optics'])
    baseline_spans=spans.copy()
    reflection = np.array([side,1,1])
    probes = [visibility_probes(g*reflection) for g in groups[:2]] if blockers else []
    cache = {}
    def evaluate(yaw,pitch,radius):
        mount=orbit(yaw,pitch);camera=mount[:,2]*radius
        q=(xyz-camera)@(mount@rot0)
        depth=-q[:,2:3]
        if depth.min()<.37:return None
        uv=q[:,:2]/depth*[1,-1]
        near,far,lower=np.split(uv,[counts[0],sum(counts)])
        ends=lambda v:(v.max(axis=0)+v.min(axis=0))*.5
        points=np.vstack([ends(near),ends(far),lower])
        ext=np.array([np.ptp(near,axis=0),np.ptp(far,axis=0)])
        mid=np.average(points,axis=0,weights=weights[:,0]);goal_mid=np.average(goal,axis=0,weights=weights[:,0])
        d=points-mid
        k=(np.sum(weights*d*(goal-goal_mid))+.23*np.sum(ext*spans)+.012*p0[0])/(np.sum(weights*d*d)+.23*np.sum(ext*ext)+.012)
        offset=goal_mid-k*mid
        # Suppress noise when the native optics already hit the profile marks.
        base_offset=np.array([.5-p0[1],.5/REFERENCE_ASPECT+p0[2]])
        diff=(k*points+offset-goal)
        score=np.sum(weights*diff**2)+.003*np.sum(np.log(np.maximum(k*ext,.01)/baseline_spans)**2)
        score+=.005*((yaw-yaw0)/12)**2+.003*((pitch-pitch0)/8)**2+.002*((radius-r0)/.55)**2
        if abs(k-p0[0])<.004 and np.max(abs(offset-base_offset))<.004:
            k=p0[0];offset=base_offset
        c=camera*reflection
        visible=[]
        for points,weights_eye in probes:
            rays=points-c
            lengths=np.linalg.norm(rays,axis=1)
            clear=[blockers.ray_cast(c,ray/max(length,1.e-8),max(.001,length-.025))[0] is None
                   for ray,length in zip(rays,lengths)]
            visible.append(float(weights_eye @ clear))
        if not visible:
            visible=[1.,1.]
        # Before the optical modifiers run the fringe is only a coarse prior.
        # Preserve the reference angle unless this iris is almost fully masked.
        if not authored:
            score+=.008*max(0.,.33-min(visible))**2
        return float(score),float(k),offset,visible
    def trial_at(yaw,pitch,radius):
        key=(yaw,pitch,radius)
        if key not in cache:
            cache[key]=evaluate(*key)
        return cache[key]
    best=None
    for dy,dp,dr in [(0,0,0)]+[(y,p,r) for y in (-9,0,9) for p in (-6,0,6) for r in (-.45,0,.45,1.)]:
        a,e,d=yaw0+dy,pitch0+dp,r0+dr
        trial=trial_at(a,e,d)
        if trial and (best is None or trial[0]<best[0]):best=(trial[0],a,e,d,*trial[1:])
    if best is None:return None
    _,a,e,d,*_=best
    for dy in (-3,0,3):
        for dp in (-2,0,2):
            for dr in (-.14,0,.14):
                trial=trial_at(a+dy,e+dp,d+dr)
                if trial and trial[0]<best[0]:best=(trial[0],a+dy,e+dp,d+dr,*trial[1:])
    cost,yaw,pitch,radius,k,offset,visible=best
    reflection=np.diag([side,1,1])
    euler=Matrix(reflection@rot0@reflection).to_euler()
    win=min(1.,REFERENCE_ASPECT/aspect)
    return dict(cost=cost,angle=float(yaw),pitch=float(pitch),distance=float(radius),side=side,
                roll=abs(math.degrees(euler.z)),rotation=tuple(euler),visibility=visible,
                camera=(36*k*win,side*(.5-offset[0])*win,(offset[1]-.5/REFERENCE_ASPECT)*win))

