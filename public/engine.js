/* QuantEdge engine: estimation, projection, optimisers, risk, backtest, options. No DOM. */
const dot=(a,b)=>{let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s},sum=a=>{let s=0;for(const v of a)s+=v;return s};
const mv=(M,w)=>M.map(r=>dot(r,w)),mean=a=>sum(a)/a.length;
const sd=a=>{const m=mean(a);let s=0;for(const v of a)s+=(v-m)*(v-m);return Math.sqrt(s/Math.max(1,a.length-1))};
const corr=(a,b)=>{const x=mean(a),y=mean(b);let p=0,q=0,r=0;for(let i=0;i<a.length;i++){const u=a[i]-x,v=b[i]-y;p+=u*v;q+=u*u;r+=v*v}return p/Math.sqrt(q*r)};
function lin(A,b){const n=b.length,M=A.map((r,i)=>[...r,b[i]]);for(let c=0;c<n;c++){let p=c;for(let i=c+1;i<n;i++)if(Math.abs(M[i][c])>Math.abs(M[p][c]))p=i;[M[c],M[p]]=[M[p],M[c]];const d=M[c][c]||1e-12;for(let i=c+1;i<n;i++){const f=M[i][c]/d;if(f)for(let j=c;j<=n;j++)M[i][j]-=f*M[c][j]}}
  const x=Array(n).fill(0);for(let i=n-1;i>=0;i--){let s=M[i][n];for(let j=i+1;j<n;j++)s-=M[i][j]*x[j];x[i]=s/(M[i][i]||1e-12)}return x}
const pctl=(a,p)=>{const s=Float64Array.from(a).sort(),k=(s.length-1)*p,i=Math.floor(k);return s[i]+(s[Math.min(i+1,s.length-1)]-s[i])*(k-i)};

/* ---------- estimation: uses rows [end-window, end) only ---------- */
function estimate(rs,caps,ppy,o,end){
  end=end??rs[0].length;const n=rs.length,W=Math.min(end,Math.round(o.win*ppy)),a=end-W,wt=new Float64Array(W);
  if(o.cov=='ewma'){const l=Math.pow(.5,1/(ppy*.35));for(let t=0;t<W;t++)wt[t]=Math.pow(l,W-1-t);const s=sum(wt);for(let t=0;t<W;t++)wt[t]/=s}else wt.fill(1/W);
  const X=rs.map(r=>{const x=r.subarray(a,end),m=mean(x);return x.map(v=>v-m)}),hist=rs.map(r=>mean(r.subarray(a,end))*ppy);
  const V=X.map(()=>Array(n).fill(0));
  for(let i=0;i<n;i++){const y=X[i].map((v,t)=>v*wt[t]);for(let j=0;j<=i;j++)V[i][j]=V[j][i]=dot(y,X[j])*ppy}
  if(o.cov=='shrink'&&n>1){let c=0,k=0;for(let i=0;i<n;i++)for(let j=0;j<i;j++){c+=V[i][j]/Math.sqrt(V[i][i]*V[j][j]);k++}c/=k;
    for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(i!=j)V[i][j]=.6*V[i][j]+.4*c*Math.sqrt(V[i][i]*V[j][j])}
  for(let i=0;i<n;i++)V[i][i]+=1e-6;
  const cs=sum(caps),wm=caps.map(c=>c/cs),rf=o.rf/100,sm=mv(V,wm),pi=sm.map(v=>o.delta*v),avg=mean(hist);
  const mu=o.mu=='equil'?pi.map(v=>v+rf):hist.map(h=>o.mu=='shrink'?h+(avg-h)*o.shrink/100:h);
  return{V,mu,hist,pi,wm,rf,W,a,end,se:V.map((r,i)=>Math.sqrt(r[i]*ppy/W))}}

/* ---------- projection on {sum w = s, lo<=w<=hi, a.w<=b ...} ---------- */
function boxsum(v,C){let a=-9,b=9;const n=v.length,g=t=>{let s=0;for(let i=0;i<n;i++)s+=Math.min(C.hi[i],Math.max(C.lo[i],v[i]-t));return s};
  a=Math.min(...v)-1.5;b=Math.max(...v)+.5;for(let k=0;k<44;k++){const m=(a+b)/2;g(m)>C.s?a=m:b=m}const t=(a+b)/2;return v.map((x,i)=>Math.min(C.hi[i],Math.max(C.lo[i],x-t)))}
const viol=(w,C)=>Math.max(Math.abs(sum(w)-C.s),0,...C.hs.map(h=>(dot(h.a,w)-h.b)/h.z));
function project(v,C,it=60){let x=boxsum(v,C);if(viol(x,C)<1e-7)return x;
  const m=C.hs.length,q=Array.from({length:m+1},()=>v.map(()=>0));x=[...v];
  for(let k=0;k<it;k++){for(let j=0;j<m;j++){const h=C.hs[j],y=x.map((c,i)=>c+q[j][i]),e=Math.max(0,dot(h.a,y)-h.b)/h.zz,z=y.map((c,i)=>c-e*h.a[i]);q[j]=y.map((c,i)=>c-z[i]);x=z}
    const y=x.map((c,i)=>c+q[m][i]);x=boxsum(y,C);q[m]=y.map((c,i)=>c-x[i]);if(k>4&&viol(x,C)<1e-6)break}return x}
function constraints(st,o,extra={}){const n=st.length,s=1-o.cash/100,lo=st.map(x=>x.lo/100),hi=st.map(x=>Math.min(x.hi,o.maxw)/100),hs=[];
  const add=(a,b)=>{const zz=dot(a,a);if(zz)hs.push({a,b,zz,z:Math.max(...a.map(Math.abs))})};
  if(o.seccap<100)for(const c of new Set(st.map(x=>x.sec)))add(st.map(x=>x.sec==c?1:0),o.seccap/100);
  if(o.smallcap<100)add(st.map(x=>x.size=='Large'?0:1),o.smallcap/100);
  for(const[c,k]of[['Commodity','comcap'],['Currency','fxcap'],['Digital asset','digcap']])if(o[k]<100)add(st.map(x=>x.cls==c?1:0),o[k]/100);
  if(extra.esg){st.forEach((x,i)=>{if((x.esg==null&&(x.cls||'Equity')=='Equity')||o.excl.includes(x.sec)){hi[i]=0}});add(st.map(x=>x.esg==null?0:o.esgmin-x.esg),0);if(o.co2<700)add(st.map(x=>x.co2==null?0:x.co2-o.co2),0)}
  const C={lo,hi,s,hs};let why='';
  if(lo.some((l,i)=>l>hi[i]+1e-9))why='A minimum weight is higher than its maximum, or sits on an excluded stock.';
  else if(sum(hi)<s-1e-9)why=`The maximum weights add up to only ${Math.round(sum(hi)*100)}%, but ${Math.round(s*100)}% must be invested.`;
  else if(sum(lo)>s+1e-9)why='The minimum weights add up to more than the money to invest.';
  else if(viol(project(Array(n).fill(s/n),C,400),C)>2e-3)why='No portfolio meets every limit at once. Loosen a sector, asset class, size, ESG or carbon limit.';
  C.why=why;return C}

/* min  lam/2 w'Vw - m'w   by accelerated projected gradient */
function qp(m,V,lam,C,w,it=140){let L=0;for(const r of V){let s=0;for(const v of r)s+=Math.abs(v);L=Math.max(L,s)}L=L*lam||1;
  w=project(w,C);let y=w,t=1;for(let k=0;k<it;k++){const g=mv(V,y),x=project(y.map((v,i)=>v-(lam*g[i]-m[i])/L),C,30),u=(1+Math.sqrt(1+4*t*t))/2;let d=0;const f=(t-1)/u;y=x.map((v,i)=>{const e=v-w[i];d=Math.max(d,Math.abs(e));return v+f*e});w=x;t=u;if(d<1e-7)break}return w}
const volOf=(w,V)=>Math.sqrt(Math.max(1e-12,dot(w,mv(V,w))));
function path(m,V,C,fast){const n=fast?9:26,out=[];let w=Array(m.length).fill(C.s/m.length);for(let k=0;k<n;k++){const lam=300*Math.pow(.6/300,k/(n-1));w=qp(m,V,lam,C,w,fast?60:140);out.push({w,lam,v:volOf(w,V),m:dot(m,w)})}return out}
const best=P=>P.reduce((a,b)=>b.m/b.v>a.m/a.v+1e-9?b:a);
const ent=w=>{const s=sum(w);let h=0;for(const v of w)if(v>1e-9)h-=v/s*Math.log(v/s);return h};
const hn=w=>w.length>1?ent(w)/Math.log(w.length):0;
function parity(V,C){const n=V.length,w=V.map((r,i)=>1/Math.sqrt(r[i]));for(let k=0;k<200;k++)for(let i=0;i<n;i++){const c=dot(V[i],w)-V[i][i]*w[i];w[i]=(-c+Math.sqrt(c*c+4*V[i][i]/n))/(2*V[i][i])}const s=sum(w);return project(w.map(v=>v/s*C.s),C,200)}
/* Black-Litterman. view:{on,vs,q,conf}; on/vs are 'sector:X' or a symbol; vs may be '' for an absolute view */
function blend(st,E,views,tau){const pick=k=>{const w=st.map((x,i)=>(k=='sector:'+x.sec||k==x.s)?E.wm[i]:0),s=sum(w);return s?w.map(v=>v/s):null},P=[],Q=[],O=[],TV=E.V.map(r=>r.map(v=>v*tau));
  for(const v of views){const a=pick(v.on),b=v.vs?pick(v.vs):st.map(()=>0);if(!a||!b||!v.conf||v.on==v.vs)continue;const p=a.map((x,i)=>x-b[i]),q=dot(p,mv(TV,p));P.push(p);Q.push(v.q/100-(v.vs?0:E.rf));O.push((100/Math.min(v.conf,99.9)-1)*q)}
  if(!P.length)return{post:[...E.pi],used:0};
  const TP=P.map(p=>mv(TV,p)),A=P.map((p,i)=>P.map((_,j)=>dot(p,TP[j])+(i==j?O[i]+1e-10:0))),z=lin(A,Q.map((q,i)=>q-dot(P[i],E.pi)));
  return{post:E.pi.map((v,i)=>v+sum(z.map((c,k)=>c*TP[k][i]))),used:P.length}}

const STRATS={sharpe:'Maximum Sharpe',minvol:'Minimum volatility',bl:'Black-Litterman',esg:'ESG-constrained',parity:'Risk parity',entropy:'Entropy-constrained',util:'Your risk aversion',maxret:'Maximum return within risk limit'};
function weights(key,st,E,o,views,fast,cache={}){
  const C=constraints(st,o,{esg:key=='esg'});if(C.why)return{why:C.why};
  const n=st.length,m=E.mu.map(v=>v-E.rf),even=()=>project(Array(n).fill(C.s/n),C,200);let w;
  const base=()=>cache.p||(cache.p=path(m,E.V,C,fast));
  if(key=='sharpe')w=best(base()).w;
  if(key=='minvol')w=qp(m.map(()=>0),E.V,1,C,even(),fast?80:400);
  if(key=='bl')w=best(path(blend(st,E,views,o.tau).post,E.V,C,fast)).w;
  if(key=='esg')w=best(path(m,E.V,C,fast)).w;
  if(key=='parity')w=parity(E.V,C);
  if(key=='util')w=qp(m,E.V,o.lambda,C,even(),fast?80:300);
  if(key=='maxret'){const c=(o.volcap||16)/100,P=base(),ok=P.filter(p=>p.v<=c);w=ok.length?ok.reduce((a,b)=>b.m>a.m?b:a).w:P[0].w}
  if(key=='entropy'){const e=even(),h=o.hmin/100;if(hn(e)<h-1e-6)return{why:`The other limits allow a normalised entropy of about ${hn(e).toFixed(2)} at most. Lower the floor.`};
    w=best(base().map(p=>{let x=p.w;if(hn(x)<h){let a=0,b=1;for(let k=0;k<22;k++){const c=(a+b)/2;hn(p.w.map((v,i)=>v+(e[i]-v)*c))<h?a=c:b=c}x=p.w.map((v,i)=>v+(e[i]-v)*b)}return{w:x,v:volOf(x,E.V),m:dot(m,x)}})).w}
  w=w.map(v=>v<5e-5?0:v);let scaled=0;const v=volOf(w,E.V);if(o.volcap&&v>o.volcap/100+1e-6){scaled=o.volcap/100/v;w=w.map(x=>x*scaled)}
  return{w,scaled}}

/* ---------- risk and return ---------- */
function curve(r,a=0,b=r.length){const o=new Float64Array(b-a+1);o[0]=1;for(let t=a;t<b;t++)o[t-a+1]=o[t-a]*(1+r[t]);return o}
function dd(c){let p=-1e9,m=0;const s=Float64Array.from(c,v=>{p=Math.max(p,v);const d=v/p-1;m=Math.min(m,d);return d});return{s,m}}
function recovery(c){let p=-1,pi=0,w=0;for(let i=0;i<c.length;i++){if(c[i]>=p){w=Math.max(w,i-pi);p=c[i];pi=i}}return{longest:Math.max(w,c.length-1-pi),open:c.length-1-pi}}
function stats(r,ppy,rf,b){const n=r.length,c=curve(r),D=dd(c),v=sd(r)*Math.sqrt(ppy),ann=Math.pow(c[n],ppy/n)-1,am=mean(r)*ppy,d=rf/ppy;let q=0;for(const x of r)q+=Math.min(0,x-d)**2;
  const down=Math.sqrt(q/n*ppy),V=pctl(r,.05),tail=r.filter(x=>x<=V),o={n,total:c[n]-1,ann,am,v,sharpe:(am-rf)/v,sortino:(am-rf)/down,down,mdd:D.m,calmar:D.m?ann/-D.m:0,var:-V,cvar:-mean(tail),rec:recovery(c)};
  if(b){const x=mean(r),y=mean(b);let p=0,s=0;for(let i=0;i<n;i++){p+=(r[i]-x)*(b[i]-y);s+=(b[i]-y)**2}o.beta=p/s;o.alpha=am-rf-o.beta*(y*ppy-rf);o.treynor=(am-rf)/o.beta;const e=r.map((z,i)=>z-b[i]);o.te=sd(e)*Math.sqrt(ppy);o.ir=o.te>1e-9?mean(e)*ppy/o.te:0;o.corr=corr(r,b)}return o}
/* hold weights w, rebalance every `ev` rows, pay cost on turnover */
function hold(rs,w,rfd,a,b,ev,cost){let h=[...w],c=1-sum(w);const out=new Float64Array(b-a);for(let t=a;t<b;t++){let f=0;if((t-a)%ev==0&&t>a){let to=0;for(let i=0;i<w.length;i++)to+=Math.abs(w[i]-h[i]);f=to*cost;h=[...w];c=1-sum(w)}
    let g=c*rfd;for(let i=0;i<w.length;i++)g+=h[i]*rs[i][t];out[t-a]=(1+g)*(1-f)-1;const k=1+g;for(let i=0;i<w.length;i++)h[i]*=(1+rs[i][t])/k;c*=(1+rfd)/k}return out}
/* walk-forward: every weight is computed from data that ended before it is used */
function walk(key,st,rs,caps,ppy,o){const T=rs[0].length,ev=Math.max(1,Math.round(ppy/4)),start=Math.min(Math.round(o.win*ppy),Math.floor(T*.6)),out=[],cost=o.cost/1e4;let h=st.map(()=>0),to=0,k=0;
  for(let t=start;t<T;t+=ev){const E=estimate(rs,caps,ppy,o,t),x=weights(key,st,E,o,[],true);if(x.why)return{why:x.why};let d=0;x.w.forEach((v,i)=>d+=Math.abs(v-h[i]));if(k)to+=d;k++;
    const e=Math.min(T,t+ev),r=hold(rs,x.w,E.rf/ppy,t,e,1e9,0);r[0]=(1+r[0])*(1-d*cost)-1;out.push(...r);h=x.w.map((v,i)=>{let g=v;for(let q=t;q<e;q++)g*=1+rs[i][q];return g});const z=r.reduce((a,v)=>a*(1+v),1);h=h.map(v=>v/z)}
  return{r:Float64Array.from(out),start,turn:to/Math.max(1,k-1)*4,n:k}}
function ols(y,Xs){const k=Xs.length,my=mean(y),ms=Xs.map(mean),A=Xs.map((x,i)=>Xs.map((z,j)=>{let s=0;for(let t=0;t<y.length;t++)s+=(x[t]-ms[i])*(z[t]-ms[j]);return s})),b=Xs.map((x,i)=>{let s=0;for(let t=0;t<y.length;t++)s+=(x[t]-ms[i])*(y[t]-my);return s});return k?lin(A,b):[]}
/* bootstrap the expected returns with their own standard error and re-optimise */
function jitter(st,E,o,B,rand){const res=st.map(()=>[]);for(let b=0;b<B;b++){const mu=E.mu.map((m,i)=>m+E.se[i]*rand.n()*(o.mu=='shrink'?1-o.shrink/100:1)),x=weights('sharpe',st,{...E,mu},{...o,volcap:0},[],true);if(x.why)return null;x.w.forEach((v,i)=>res[i].push(v))}return res.map(a=>({lo:pctl(a,.1),mid:pctl(a,.5),hi:pctl(a,.9)}))}
function xirr(cf){const f=r=>cf.reduce((s,[t,v])=>s+v/Math.pow(1+r,t),0);let a=-.95,b=5;for(let k=0;k<80;k++){const m=(a+b)/2;f(a)*f(m)<=0?b=m:a=m}return(a+b)/2}

/* ---------- options: Cox-Ross-Rubinstein ---------- */
function crr({S,K,T,r,v,n,call,amer},tree){const dt=T/n,u=Math.exp(v*Math.sqrt(dt)),d=1/u,p=(Math.exp(r*dt)-d)/(u-d),q=Math.exp(-r*dt),pay=s=>Math.max(0,call?s-K:K-s);if(!(p>0&&p<1))return{bad:1,p};
  let V=Array.from({length:n+1},(_,j)=>pay(S*Math.pow(u,2*j-n)));const L=tree?[V]:0,X=tree?[V.map(()=>0)]:0;
  for(let i=n-1;i>=0;i--){const ex=[];V=Array.from({length:i+1},(_,j)=>{const c=q*(p*V[j+1]+(1-p)*V[j]),e=pay(S*Math.pow(u,2*j-i));ex.push(amer&&e>c+1e-9?1:0);return amer?Math.max(c,e):c});if(tree){L.unshift(V);X.unshift(ex)}}
  return{price:V[0],p,u,d,L,X}}
const ncdf=x=>{const t=1/(1+.2316419*Math.abs(x)),y=1-Math.exp(-x*x/2)/2.50662827463*t*(.31938153+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x<0?1-y:y};
function bs({S,K,T,r,v,call}){const a=(Math.log(S/K)+(r+v*v/2)*T)/(v*Math.sqrt(T)),b=a-v*Math.sqrt(T);return call?S*ncdf(a)-K*Math.exp(-r*T)*ncdf(b):K*Math.exp(-r*T)*ncdf(-b)-S*ncdf(-a)}
function greeks(o){const m={...o,n:Math.max(o.n,120)},f=x=>crr({...m,...x}).price,h=o.S*.02,p=f({}),up=f({S:o.S+h}),dn=f({S:o.S-h}),e=Math.min(1/365,o.T/4);return{delta:(up-dn)/2/h,gamma:(up-2*p+dn)/h/h,theta:(f({T:o.T-e})-p)/(e*365),vega:(f({v:o.v+.01})-f({v:o.v-.01}))/2,rho:(f({r:o.r+.01})-f({r:o.r-.01}))/2}}

/* ---------- risk lab ---------- */
/* eigenvalues and vectors of a symmetric matrix (Jacobi), largest first */
function eig(A){const n=A.length,a=A.map(r=>[...r]),V=a.map((_,i)=>a.map((_,j)=>+(i==j)));for(let k=0;k<60;k++){let off=0;for(let p=0;p<n;p++)for(let q=p+1;q<n;q++){off+=a[p][q]**2;if(Math.abs(a[p][q])<1e-15)continue;const th=(a[q][q]-a[p][p])/(2*a[p][q]),t=(th>=0?1:-1)/(Math.abs(th)+Math.sqrt(th*th+1)),c=1/Math.sqrt(t*t+1),s=t*c;
    for(let i=0;i<n;i++){const x=a[i][p],y=a[i][q];a[i][p]=c*x-s*y;a[i][q]=s*x+c*y}for(let i=0;i<n;i++){const x=a[p][i],y=a[q][i];a[p][i]=c*x-s*y;a[q][i]=s*x+c*y}for(let i=0;i<n;i++){const x=V[i][p],y=V[i][q];V[i][p]=c*x-s*y;V[i][q]=s*x+c*y}}if(off<1e-18)break}
  return a.map((_,i)=>({l:a[i][i],v:V.map(r=>r[i])})).sort((x,y)=>y.l-x.l)}
/* effective number of independent bets: exponential of the entropy of variance shares across principal components */
function bets(w,V){const s=eig(V).map(e=>dot(e.v,w)**2*Math.max(0,e.l)),t=sum(s)||1;let h=0;for(const x of s)if(x/t>1e-12)h-=x/t*Math.log(x/t);return{n:Math.exp(h),share:s.map(x=>x/t)}}
const zq=p=>{let a=-8,b=8;for(let k=0;k<60;k++){const m=(a+b)/2;ncdf(m)<p?a=m:b=m}return(a+b)/2};
function moments(r){const m=mean(r),s=sd(r);let k3=0,k4=0;for(const x of r){const z=(x-m)/s;k3+=z**3;k4+=z**4}return{m,s,skew:k3/r.length,kurt:k4/r.length-3}}
/* one-day loss exceeded with probability 1-c: history, normal curve, and normal corrected for skew and fat tails (Cornish-Fisher) */
function vars(r,c){const{m,s,skew:S,kurt:K}=moments(r),z=zq(1-c),y=z+(z*z-1)*S/6+(z**3-3*z)*K/24-(2*z**3-5*z)*S*S/36,ten=[];let g=0;for(let t=0;t<r.length;t++){g+=Math.log1p(r[t]);if(t>=10)g-=Math.log1p(r[t-10]);if(t>=9)ten.push(Math.expm1(g))}return{hist:-pctl(r,1-c),norm:-(m+z*s),cf:-(m+y*s),ten:-pctl(ten,1-c)}}
/* was yesterday's 95% VaR right? Kupiec's proportion-of-failures test */
function vartest(r,win,c=.95){let x=0,n=0;for(let t=win;t<r.length;t++){n++;if(r[t]<pctl(r.subarray(t-win,t),1-c))x++}const p=1-c,q=x/n,ll=(a)=>(x?x*Math.log(a):0)+(n-x?(n-x)*Math.log(1-a):0),lr=-2*(ll(p)-ll(q));return{x,n,exp:n*p,pv:2*(1-ncdf(Math.sqrt(Math.max(0,lr))))}}
function falls(c,k=5){const o=[];let pk=0,lo=0;for(let t=1;t<=c.length;t++){if(t==c.length||c[t]>=c[pk]){if(c[lo]/c[pk]-1<-.001)o.push({a:pk,b:lo,e:t==c.length?null:t,d:c[lo]/c[pk]-1});pk=lo=t}else if(c[t]<c[lo])lo=t}return o.sort((x,y)=>x.d-y.d).slice(0,k)}

/* ---------- long-term plan ---------- */
/* Resample six-month blocks of the portfolio's own history, re-centred on the planning return. Each path is start*A + monthly*B, so any saving rate can be answered at once. Blocks wrap around the end of the history, so every month is equally likely. */
function future(r,ppy,yearly,years,rand,N=1000){const n=Math.max(1,Math.round(ppy/12)),k=Math.floor(r.length/n),m=Float64Array.from({length:k},(_,i)=>{let s=0;for(let t=0;t<n;t++)s+=Math.log1p(r[r.length-(k-i)*n+t]);return s}),mu=mean(m),c=Math.log1p(yearly)/12,B=Math.min(6,k),T=years*12,A=Array.from({length:years+1},()=>new Float64Array(N)),D=A.map(()=>new Float64Array(N));
  for(let p=0;p<N;p++){let a=1,d=0,j=0;A[0][p]=1;for(let t=0;t<T;t++){if(t%B==0)j=Math.floor(rand.u()*k);const g=Math.exp(m[(j+t%B)%k]-mu+c);a*=g;d=d*g+1;if(t%12==11){A[(t+1)/12][p]=a;D[(t+1)/12][p]=d}}}
  const end=(s,q,y=years)=>A[y].map((a,i)=>s*a+q*D[y][i]);return{end,chance:(s,q,goal)=>end(s,q).filter(v=>v>=goal).length/N,band:(s,q)=>[.1,.5,.9].map(z=>A.map((_,y)=>pctl(end(s,q,y),z)))}}
/* highest planning return with no more risk than v0 */
function atRisk(m,V,C,v0){let w=qp(m.map(()=>0),V,1,C,m.map(()=>C.s/m.length),400);if(volOf(w,V)>v0)return{w,v:volOf(w,V),over:1};let a=Math.log(.05),b=Math.log(3000);for(let k=0;k<26;k++){const c=(a+b)/2,x=qp(m,V,Math.exp(c),C,w,200);if(volOf(x,V)<=v0){w=x;b=c}else a=c}return{w:w.map(x=>x<5e-4?0:x),v:volOf(w,V)}}
if(typeof module!='undefined')module.exports={estimate,constraints,project,qp,path,best,parity,blend,weights,stats,hold,walk,jitter,crr,bs,greeks,xirr,hn,viol,volOf,STRATS,sum,dot,mv,curve,corr,lin,eig,bets,vars,vartest,falls,future,atRisk,moments,pctl,mean,sd};
