import math,random
def fan():
    random.seed(4)
    def sm(a,b,x):
        t=max(0,min(1,(x-a)/(b-a)));return t*t*(3-2*t)
    def ell(x,y,cx,cy,rx,ry,r=0):
        c,s=math.cos(r),math.sin(r);u=(x-cx)*c+(y-cy)*s;v=-(x-cx)*s+(y-cy)*c
        return (math.hypot(u/rx,v/ry)-1)*min(rx,ry)
    noise={}
    def n(a,b):
        k=(round(a),round(b))
        return noise.setdefault(k,random.random())
    B={}
    cx,cy=300,-70
    for i,r in enumerate(range(130,672,9)):
        m=int(r*math.radians(62)/8.2)
        for j in range(m+1):
            t=math.radians(-31+62*j/m);x=cx+r*math.sin(t);y=cy+r*math.cos(t)
            v=.30+.34*n(i/2,t*9)+.22*random.random()
            v*=1-.45*(r-130)/540
            sac=ell(x,y,305,345,178,118,-.08)
            if abs(sac)<9: v=.85
            if sac<-7: v=.03
            head=ell(x,y,226,352,55,47,-.2)
            body=ell(x,y,346,372,84,40,.10)
            limb=min(ell(x,y,352,316,30,9,-.7),ell(x,y,420,330,34,10,-.9),ell(x,y,272,318,9,16,.3))
            if body<0: v=.42+.25*random.random()
            if abs(body)<6 and y>372: v=.98
            if limb<0: v=.8
            if head<0: v=.30+.15*random.random()
            if abs(head)<7: v=1
            w=round(min(1,v)*6.4*2)/2
            if w>=.5: B.setdefault(w,[]).append(f'M{x:.0f} {y:.0f}h0')
    return ''.join(f'<path stroke-width="{w}" d="{"".join(p)}"></path>' for w,p in sorted(B.items()))
