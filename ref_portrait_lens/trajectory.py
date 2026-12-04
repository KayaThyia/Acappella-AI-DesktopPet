# SPDX-License-Identifier: GPL-3.0-or-later
"""Retarget the recorded continuous optical path in the moving head's frame."""
from pathlib import Path
import json
import numpy as np
from mathutils import Matrix,Quaternion
from .reference_optics import decompose,orbit
from .proportions import REFERENCE_ASPECT

def install(cam,root,auto,aspect):
    from .shot import drive
    profile=json.loads(Path(__file__).with_name('trajectory.json').read_text('utf8'))
    yaw,pitch,radius,_=decompose()
    correction=Matrix(orbit(auto['angle'],auto['pitch'])@orbit(yaw,pitch).T).to_quaternion()
    side=auto['side'];reflection=np.diag([side,1,1])
    end_optics=np.array(auto['camera'])
    win=min(1.,REFERENCE_ASPECT/aspect)
    base_end=np.array(profile[-1][2])*[win,win*side,win]
    t=np.linspace(0.,1.,len(profile));positions=[];rotations=[];optics=[]
    for p,(xyz,q,parameters) in zip(t,profile):
        extra=Quaternion().slerp(correction,float(p)).to_matrix()
        positions.append(reflection@np.array(extra)@xyz*(auto['distance']/radius)**p)
        spin=Matrix(reflection@np.array(extra)@np.array(Quaternion(q).to_matrix())@reflection).to_quaternion()
        if rotations and np.dot(rotations[-1],np.array(spin))<0:spin.negate()
        rotations.append(np.array(spin))
        params=np.array(parameters)*[win,win*side,win]
        params[0]*=(end_optics[0]/base_end[0])**p
        params[1:]+=(end_optics-base_end)[1:]*p
        optics.append(params)
    if 'terminal_rotation' in auto:
        last=Quaternion(rotations[-1]).normalized()
        requested=Quaternion(auto['terminal_rotation']).normalized()
        turn=requested@last.inverted()
        if turn.w<0:turn.negate()
        offset=np.asarray(auto['terminal_position'])-positions[-1]
        for i,p in enumerate(t):
            blend=float(p*p*(3.-2.*p))
            positions[i]=positions[i]+blend*offset
            q=Quaternion().slerp(turn,blend)@Quaternion(rotations[i])
            if i and np.dot(q,rotations[i-1])<0:q.negate()
            rotations[i]=np.asarray(q)
    cam.parent=root;cam.rotation_mode='QUATERNION' 
    def expression(values):
        # Preserve the exact optical end stops and fit the smooth in-between path.
        a,b=values[0],values[-1]-values[0]
        resid=values-(a+t*b);mid=t[1:-1]
        c=np.polynomial.polynomial.polyfit(mid,resid[1:-1]/(mid*(1-mid)),4)
        nested=f'{c[-1]:.10g}'
        for val in reversed(c[:-1]):nested=f'({val:.10g}+p*{nested})'
        return f'{a:.10g}+p*({b:.10g}+(1-p)*{nested})'
    for owner,prop,samples in [(cam,'location',positions),(cam,'rotation_quaternion',rotations)]:
        for i,col in enumerate(np.asarray(samples).T):drive(owner,prop,i,root,expression(col))
    for prop,col in zip(('lens','shift_x','shift_y'),np.array(optics).T):drive(cam.data,prop,None,root,expression(col))

