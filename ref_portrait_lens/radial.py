# SPDX-License-Identifier: GPL-3.0-or-later
"""A reversible head-shot projection in camera space, shared by skin, fringe and lids."""
import bpy
import numpy as np
from .binding import belongs_to
from .proportions import Projection,facial_marks

def install(context,root,cam,m,auto,profile):
    # Use painted iris / eye-island landmarks when the eyes share a facial texture.
    style=not bool(root.get('optical_guide'))
    proj=Projection(cam,context.scene.render,1)
    samples=[]
    screen_eyes,marks,_=facial_marks(context,m,proj,optical_sample=samples)
    if len(screen_eyes)!=2:return
    bounds=[]
    for location,extent in screen_eyes:
        size=np.abs(extent/proj.gain)
        bounds.append(((location-proj.offset)/proj.gain,np.linalg.norm(size)*.5,size[0]))
    near,far=(bounds if root['end_angle']>=0 else bounds[::-1])
    sep=np.linalg.norm(near[0]-far[0])
    if sep<.04:return
    across=(far[0]-near[0])/sep
    down=np.array([across[1],-across[0]])
    if down[1]>0:down=-down
    origin=near[0]+.34*(far[0]-near[0])+.075*sep*down
    mouth=(marks['mouth']-proj.offset)/proj.gain if 'mouth' in marks else None
    chin=(marks['chin']-proj.offset)/proj.gain if 'chin' in marks else None
    root['radial_strength']=1. if style else 0.
    root.id_properties_ui('radial_strength').update(min=0.,max=1.2,default=1. if style else 0.,description='终帧的等距径向投影强度，1 为标准强度')
    if mouth is not None:
        root['mouth_compact']=0.
        root.id_properties_ui('mouth_compact').update(min=0.,max=1.,default=0.,description='仅沿双眼连线收拢嘴角，0 关闭')
    root['nose_convergence']=1.
    root['far_eye_compensation']=1.
    root['near_eye_emphasis']=0.
    root.id_properties_ui('near_eye_emphasis').update(min=0.,max=.10,default=0.,description='围绕近眼中心等比放大，0 为原版，0.10 为额外增益上限')
    if style:
        root['fringe_clearance']=.35
        root.id_properties_ui('fringe_clearance').update(min=0.,max=1.,description='在挡瞳位置轻拨发梢，0 关闭')
    root.id_properties_ui('nose_convergence').update(min=0.,max=1.,description='鼻梁和鼻尖的径向保护与深度后收')
    root.id_properties_ui('far_eye_compensation').update(min=0.,max=2.,description='1 自动，超过 1 时手动放大远眼，总增幅上限 15%')
    root.update_tag()
    context.view_layer.update()
    group=bpy.data.node_groups.new('Portrait Lens · Camera-space fisheye','GeometryNodeTree')
    group['pl_owner']=root
    for direction in ('INPUT','OUTPUT'):
        group.interface.new_socket(name='Geometry',in_out=direction,socket_type='NodeSocketGeometry')
    group.is_modifier=True
    nodes=group.nodes;links=group.links
    def node(kind,label):
        n=nodes.new(kind);n.label=label
        return n
    def put(socket,value):
        if isinstance(value,bpy.types.NodeSocket):links.new(value,socket)
        else:socket.default_value=value
    def scalar(op,left,right=None):
        n=node('ShaderNodeMath',op.title());n.operation=op;put(n.inputs[0],left)
        if right is not None:put(n.inputs[1],right)
        return n.outputs[0]
    def vector(op,left,right):
        n=node('ShaderNodeVectorMath',op.title());n.operation=op;put(n.inputs[0],left)
        put(n.inputs['Scale'] if op=='SCALE' else n.inputs[1],right)
        return n.outputs[1] if op=='DISTANCE' else n.outputs[0]
    def transform(value,matrix,label):
        n=node('FunctionNodeTransformPoint',label);put(n.inputs['Vector'],value);put(n.inputs['Transform'],matrix)
        return n.outputs[0]
    def ramp(value,low,high):
        n=node('ShaderNodeMapRange','Smooth transition');n.interpolation_type='SMOOTHERSTEP';n.clamp=True
        put(n.inputs[0],value);put(n.inputs[1],low);put(n.inputs[2],high)
        return n.outputs[0]
    def control(key,label):
        socket=node('ShaderNodeValue',label).outputs[0]
        driver=socket.driver_add('default_value').driver
        var=driver.variables.new()
        var.name='value'
        var.targets[0].id=root
        var.targets[0].data_path='["'+key+'"]'
        driver.expression='value'
        return socket

    geom=node('NodeGroupInput','Source mesh');out=node('NodeGroupOutput','Projected mesh')
    info=node('GeometryNodeObjectInfo','Portrait camera');info.transform_space='RELATIVE';info.inputs['Object'].default_value=cam
    matrix=info.outputs['Transform'];inv=node('FunctionNodeInvertMatrix','Object to camera');put(inv.inputs[0],matrix)
    pos=node('GeometryNodeInputPosition','Deformed surface').outputs[0]
    view=transform(pos,inv.outputs[0],'Camera coordinates')
    split=node('ShaderNodeSeparateXYZ','Camera depth');put(split.inputs[0],view)
    depth=scalar('MULTIPLY',split.outputs['Z'],-1.)
    safe=scalar('MAXIMUM',depth,.05)
    plane=vector('MULTIPLY',view,(1.,1.,0.))
    uv=vector('SCALE',plane,scalar('DIVIDE',1.,safe))
    npos=(*near[0],0.);fpos=(*far[0],0.)
    center3=(*origin,0.)
    radius=scalar('DIVIDE',vector('DISTANCE',uv,center3),float(sep))
    near_dist=scalar('DIVIDE',vector('DISTANCE',uv,npos),float(sep))
    far_dist=scalar('DIVIDE',vector('DISTANCE',uv,fpos),float(sep))
    # Normalize the equidistant projection near the ocular radius and bound
    # its ray displacement. Distant collar vertices cannot swing up into frame.
    k=.88;unit=.82;limit=.118
    angle=scalar('ARCTANGENT',scalar('MULTIPLY',radius,k/unit))
    projected=scalar('MULTIPLY',angle,unit/float(np.arctan(k)))
    displacement=scalar('SUBTRACT',projected,radius)
    bounded=scalar('MULTIPLY',limit,scalar('TANH',scalar('DIVIDE',displacement,limit)))
    gain=scalar('DIVIDE',bounded,scalar('MAXIMUM',radius,.0001))
    offset=vector('SCALE',vector('SUBTRACT',uv,center3),gain)
    inner=float(np.clip(near[1]/sep*1.15,.19,.43))
    outer=float(np.clip(far[1]/sep*1.45,.28,.48))
    offset=vector('SCALE',offset,ramp(near_dist,inner,inner+.43))
    far_weight=scalar('ADD',.25,scalar('MULTIPLY',.75,ramp(far_dist,outer*.85,outer+.62)))
    offset=vector('SCALE',offset,far_weight)
    if mouth is not None:
        lip_delta=vector('SUBTRACT',uv,(*mouth,0.))
        axis=node('ShaderNodeVectorMath','Lip width along eye line');axis.operation='DOT_PRODUCT'
        put(axis.inputs[0],lip_delta);put(axis.inputs[1],(*across,0.))
        dot=node('ShaderNodeVectorMath','Distance below lips');dot.operation='DOT_PRODUCT'
        put(dot.inputs[0],lip_delta);put(dot.inputs[1],(*down,0.))
        below=dot.outputs['Value']
    if mouth is not None and chin is not None:
        # Along the lower midline, approximate the same radial projection by
        # its secant between this mesh's own lip and chin. A single affine
        # map keeps straight segments straight and both lip corners connected.
        def optical_offset(pt):
            vec=(pt-origin)/sep
            r=max(.0001,np.linalg.norm(vec))
            dr=unit*np.arctan(k*r/unit)/np.arctan(k)-r
            return vec*(sep/r)*limit*np.tanh(dr/limit)
        mouth_shift=optical_offset(mouth)
        chin_shift=optical_offset(chin)
        height=(chin-mouth)@down
        if height>.06*sep:
            rate=np.clip((chin_shift-mouth_shift)/height,-.27,.27)
            parallel=vector('ADD',(*mouth_shift,0.),vector('SCALE',(*rate,0.),below))
            lateral=scalar('ABSOLUTE',axis.outputs['Value'])
            midline=scalar('SUBTRACT',1.,ramp(lateral,.28*sep,.72*sep))
            blend=scalar('MULTIPLY',ramp(below,-.48*sep,-.075*sep),midline)
            offset=vector('ADD',offset,vector('SCALE',vector('SUBTRACT',parallel,offset),blend))
    head_limit=max(1.40,float(np.linalg.norm(chin-origin)/sep+.12)) if chin is not None else 1.45
    envelope=scalar('MULTIPLY',ramp(depth,.10,.46),scalar('SUBTRACT',1.,ramp(radius,head_limit,head_limit+.74)))
    amount=node('ShaderNodeValue','Animated lens strength').outputs[0]
    # A capsule follows the nose from upper bridge to tip. The depth gate keeps
    # nearby projections of the jaw and the back of the head out of the field.
    from .style_camera import eye_targets
    nose,relief,frontal_widths,_=profile
    axes=np.array([m['right'],m['up'],m['front']])
    unit=float(m['unit'])
    bridge=nose*np.array([1.,.30,.52])
    world=np.array([bridge,nose])@axes*unit+np.asarray(m['center'])
    xy,depths=proj.project(world)
    slopes=(xy-proj.offset)/proj.gain
    segment=slopes[1]-slopes[0]
    rel=vector('SUBTRACT',uv,(*slopes[0],0.))
    dot=node('ShaderNodeVectorMath','Along nose bridge');dot.operation='DOT_PRODUCT'
    put(dot.inputs[0],rel);put(dot.inputs[1],(*(segment/max(1e-8,segment@segment)),0.))
    along=scalar('MINIMUM',1.,scalar('MAXIMUM',0.,dot.outputs['Value']))
    perpendicular=vector('SUBTRACT',rel,vector('SCALE',(*segment,0.),along))
    dist=vector('DISTANCE',perpendicular,(0.,0.,0.))
    optical_scale=max(1.e-8,abs(cam.matrix_world.to_scale().z))
    nose_depth=scalar('ADD',float(depths[0,0]/optical_scale),
                      scalar('MULTIPLY',along,float((depths[1,0]-depths[0,0])/optical_scale)))
    depth_error=scalar('ABSOLUTE',scalar('SUBTRACT',depth,nose_depth))
    local_unit=unit/optical_scale
    nose_mask=scalar('MULTIPLY',scalar('SUBTRACT',1.,ramp(dist,.075*sep,.26*sep)),
                     scalar('SUBTRACT',1.,ramp(depth_error,.10*local_unit,.32*local_unit)))
    nose_weight=scalar('MULTIPLY',nose_mask,control('nose_convergence','鼻梁收敛'))
    offset=vector('SCALE',offset,scalar('SUBTRACT',1.,scalar('MULTIPLY',.70,nose_weight)))
    if mouth is not None:
        # samples[3] is the same 3D landmark that produced the projected mouth center.
        lip_world=np.asarray(m['center'])+samples[3]@axes*unit
        lip_depth=float(proj.project(lip_world)[1][0])/optical_scale
        ellipse=node('ShaderNodeCombineXYZ','Lip ellipse in eye-spacing units')
        put(ellipse.inputs['X'],scalar('DIVIDE',axis.outputs['Value'],.24*sep))
        put(ellipse.inputs['Y'],scalar('DIVIDE',below,.11*sep))
        lip_radius=vector('DISTANCE',ellipse.outputs[0],(0.,0.,0.))
        lip_mask=scalar('SUBTRACT',1.,ramp(lip_radius,.70,1.))
        lower_gate=scalar('SUBTRACT',1.,ramp(below,.09*sep,.13*sep))
        lip_mask=scalar('MULTIPLY',lip_mask,lower_gate)
        depth_delta=scalar('SUBTRACT',depth,lip_depth)
        depth_delta.node.label='Lip surface depth difference'
        z_error=scalar('ABSOLUTE',depth_delta)
        lip_mask=scalar('MULTIPLY',lip_mask,scalar('SUBTRACT',1.,ramp(z_error,.16*local_unit,.42*local_unit)))
        strength=scalar('MULTIPLY',-.14/.75,control('mouth_compact','嘴宽收敛'))
        pull=scalar('MULTIPLY',axis.outputs['Value'],scalar('MULTIPLY',strength,lip_mask))
        offset=vector('ADD',offset,vector('SCALE',(*across,0.),pull))
    tuck=float(.12*np.clip(relief/.30,0.,1.)*local_unit)
    ratio=near[2]/max(1.e-6,far[2])
    far_width=far[2]*abs(proj.gain[0])
    _,target_far=eye_targets(frontal_widths,auto['side'])
    # No compensation in the normal range. Both thresholds are continuous at entry.
    narrow_gain=.55*max(0.,.80*target_far/max(.025,far_width)-1.)
    ratio_gain=.65*max(0.,ratio/1.68-1.)
    # Leave a little headroom above the automatic setting for the manual trim.
    auto_far=min(.12,max(narrow_gain,ratio_gain))
    comp=control('far_eye_compensation','远眼补偿')
    auto_part=scalar('MULTIPLY',auto_far,scalar('MINIMUM',comp,1.))
    trim=scalar('MAXIMUM',0.,scalar('SUBTRACT',comp,1.))
    far_gain=scalar('ADD',auto_part,scalar('MULTIPLY',min(.12,.15-auto_far),trim))
    near_gain=float(np.clip(1.60*(1.+auto_far)/max(.35,ratio),.84,1.28)-1.)
    # Only the optional gain fades at the iris rim. The original gain keeps its
    # full falloff, including at zero trim, to reproduce the baseline silhouette.
    rim=scalar('SUBTRACT',1.,ramp(near_dist,inner*.87,inner+.08))
    trim=scalar('MULTIPLY',control('near_eye_emphasis','近眼强调'),rim)
    near_gain=scalar('ADD',near_gain,trim)
    for pivot,dist,gain_factor,radius_eye in [(npos,near_dist,near_gain,inner),(fpos,far_dist,far_gain,outer)]:
        weight=scalar('SUBTRACT',1.,ramp(dist,radius_eye*.87,radius_eye+.39))
        local=vector('SCALE',vector('SUBTRACT',uv,pivot),scalar('MULTIPLY',weight,gain_factor))
        offset=vector('ADD',offset,local)
    if style:
        # Only fringe geometry receives clearance around an obstructed iris.
        hair_materials=set()
        hair_objects=set()
        for ob in context.scene.objects:
            if ob.type!='MESH' or ob.hide_render or not belongs_to(ob,m['rig']):continue
            def is_hair(name):
                return any(word in name.casefold() for word in ('hair','bang','fringe','刘海','头发','髪'))
            if is_hair(ob.name):hair_objects.add(ob)
            hair_materials.update(mat for mat in ob.data.materials if mat and is_hair(mat.name))
        other_mats={mat for ob in context.scene.objects if ob.type=='MESH' and ob not in hair_objects for mat in ob.data.materials if mat}
        hair_materials.update(mat for ob in hair_objects for mat in ob.data.materials if mat and mat not in other_mats)
        masks=[]
        for mat in sorted(hair_materials,key=lambda item:item.name):
            sel=node('GeometryNodeMaterialSelection','Hair material')
            sel.inputs['Material'].default_value=mat;masks.append(sel.outputs[0])
        # Only exclusive material assignments participate in hair clearance.
        if masks:
            select=masks[0]
            for mask in masks[1:]:select=scalar('MAXIMUM',select,mask)
            from .optics import final_visibility
            actual=final_visibility(context,m,cam)
            coverage=auto['visibility'] if actual is None else actual
            clearance=coverage if root['end_angle']>=0 else coverage[::-1]
            weights=[]
            eye_centers=m['eyes'] if root['end_angle']>=0 else m['eyes'][::-1]
            for eye,dist,visible in zip(eye_centers,(near_dist,far_dist),clearance):
                reach=scalar('SUBTRACT',1.,ramp(dist,.08,.34))
                eye_depth=float(proj.project(np.asarray(eye))[1][0])/optical_scale
                front=scalar('SUBTRACT',1.,ramp(depth,eye_depth+.03*local_unit,eye_depth+.20*local_unit))
                strength=float(np.clip((.90-visible)*.45,0.,.14))
                weights.append(scalar('MULTIPLY',strength,scalar('MULTIPLY',front,reach)))
            weight=scalar('MAXIMUM',*weights)
            side_sign=scalar('SUBTRACT',scalar('MULTIPLY',2.,scalar('GREATER_THAN',weights[1],weights[0])),1.)
            lateral=vector('SCALE',(*across,0.),scalar('MULTIPLY',.70,side_sign))
            direction=vector('ADD',lateral,(*(-.30*down),0.))
            magnitude=scalar('MULTIPLY',weight,control('fringe_clearance','刘海避让'))
            offset=vector('ADD',offset,vector('SCALE',direction,scalar('MULTIPLY',sep,scalar('MULTIPLY',select,magnitude))))
    gain=scalar('MULTIPLY',envelope,amount)
    delta=vector('SCALE',offset,scalar('MULTIPLY',gain,safe))
    delta=vector('ADD',delta,vector('SCALE',(0.,0.,-tuck),scalar('MULTIPLY',gain,nose_weight)))
    if style and root.get('mode')=='仅镜头' and m['method']=='虹膜材质':
        # Move separately drawn irises and glints together; never slide a face atlas.
        eye_mats=set()
        for ob in context.scene.objects:
            if ob.type!='MESH' or ob.hide_render or not belongs_to(ob,m['rig']):continue
            for mat in ob.data.materials:
                if mat is None:continue
                label=mat.name.casefold()
                if label in ('eye','eyes','eye_highlight') or any(word in label for word in ('iris','虹膜')):
                    eye_mats.add(mat)
        if eye_mats:
            selection=None
            for mat in sorted(eye_mats,key=lambda item:item.name):
                select=node('GeometryNodeMaterialSelection','Painted eye layer')
                select.inputs['Material'].default_value=mat
                selection=select.outputs[0] if selection is None else scalar('MAXIMUM',selection,select.outputs[0])
            gaze=node('ShaderNodeValue','Iris gaze').outputs[0]
            drv=gaze.driver_add('default_value').driver
            for name,key in [('p','perspective'),('g','gaze')]:
                v=drv.variables.new();v.name=name;v.type='SINGLE_PROP';v.targets[0].id=root;v.targets[0].data_path='["'+key+'"]'
            drv.expression='g*p*p*(3-2*p)'
            for eye,dist in zip(m['eyes'],
                                      [near_dist,far_dist] if root['end_angle']>=0 else [far_dist,near_dist]):
                ray=(cam.matrix_world.translation-eye).normalized()
                tangent=ray-m['front']*ray.dot(m['front'])
                slide=(proj.project(np.array(eye+tangent*m['unit']*.15))[0]-proj.project(np.array(eye))[0])/proj.gain
                magnitude=np.linalg.norm(slide)
                slide*=min(1.,.077*sep/max(1.e-8,magnitude))
                feather=scalar('SUBTRACT',1.,ramp(dist,.32,.49))
                gain=scalar('MULTIPLY',scalar('MULTIPLY',selection,feather),gaze)
                delta=vector('ADD',delta,vector('SCALE',(*slide,0.),scalar('MULTIPLY',safe,gain)))
            root['mode']='独立虹膜图层注视'
    # Transform the offset as a direction. At zero strength the offset is exactly zero.
    direction=node('FunctionNodeTransformDirection','Back to mesh space')
    put(direction.inputs['Direction'],delta);put(direction.inputs['Transform'],matrix)
    place=node('GeometryNodeSetPosition','Radial projection')
    put(place.inputs['Geometry'],geom.outputs['Geometry']);put(place.inputs['Offset'],direction.outputs[0])
    put(out.inputs['Geometry'],place.outputs[0])
    # Arrange by dependency depth for editing in the Geometry Nodes editor.
    columns={}
    for nd in nodes:
        parents=[link.from_node for sock in nd.inputs for link in sock.links]
        nd['pl_column']=1+max((int(parent.get('pl_column',0)) for parent in parents),default=-1)
        col=nd['pl_column'];row=columns.get(col,0);nd.location=(200*col,-180*row);columns[col]=row+1
    out.location=(place.location.x+220,place.location.y)
    for obj in context.scene.objects:
        if obj.type=='MESH' and not obj.hide_render and belongs_to(obj,m['rig']):
            mod=obj.modifiers.new('Portrait Lens · Radial projection','NODES');mod.node_group=group
            obj.update_tag()
    driver=amount.driver_add('default_value').driver
    driver.type='SCRIPTED'
    for name,key in [('p','perspective'),('c','radial_strength')]:
        v=driver.variables.new();v.name=name;v.type='SINGLE_PROP'
        v.targets[0].id=root;v.targets[0].data_path='["'+key+'"]'
    driver.expression='c*p*p*(3-2*p)'
