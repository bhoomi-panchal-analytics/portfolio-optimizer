/* Sample universe. Company names and identifiers are real; every price, return,
   fundamental, ESG score and flow is SIMULATED from a fixed seed. */
function rng(seed){let a=seed>>>0;const u=()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
  return{u,n:()=>Math.sqrt(-2*Math.log(1-u()))*Math.cos(6.283185307*u()),r:(a,b)=>a+(b-a)*u()}}
const DAY=864e5,NDAY=2610,END=Date.UTC(2026,11,22);
/* fixed-date closures, enough to give about 252 sessions a year */
const HOL=['01-01','01-26','03-08','03-29','04-14','05-01','06-17','08-15','08-27','10-02','10-24','11-05','12-25'];
const DATES=globalThis.QE?.market.dates||(()=>{const o=[];for(let d=END;o.length<NDAY;d-=DAY){const k=new Date(d).getUTCDay();const h=new Date(d).toISOString().slice(5,10);if(k&&k<6&&!HOL.includes(h))o.push(d)}return o.reverse()})();
const SECTORS=['Banking','IT','Energy','FMCG','Auto','Pharma','Metals','Industrials','Utilities','Realty','Consumer','Telecom'];

/* symbol|name|sector|BSE|ISIN|size weight|beta|own vol %|drift % */
const STOCKROWS=`RELIANCE|Reliance Industries|Energy|500325|INE002A01018|18|1.05|17|13
HDFCBANK|HDFC Bank|Banking|500180|INE040A01034|14|1.0|14|12
TCS|Tata Consultancy Services|IT|532540|INE467B01029|12|.75|15|10
BHARTIARTL|Bharti Airtel|Telecom|532454|INE397D01024|11|.8|19|17
ICICIBANK|ICICI Bank|Banking|532174|INE090A01021|9.5|1.1|15|16
SBIN|State Bank of India|Banking|500112|INE062A01020|8|1.2|20|14
INFY|Infosys|IT|500209|INE009A01021|6.5|.8|17|11
HINDUNILVR|Hindustan Unilever|FMCG|500696|INE030A01027|5.5|.55|14|8
ITC|ITC Limited|FMCG|500875|INE154A01025|5|.65|15|9
LT|Larsen & Toubro|Industrials|500510|INE018A01030|5.2|1.15|16|15
HCLTECH|HCL Technologies|IT|532281|INE860A01027|4.2|.8|18|14
MARUTI|Maruti Suzuki India|Auto|532500|INE585B01010|4.4|.9|18|11
SUNPHARMA|Sun Pharmaceutical Industries|Pharma|524715|INE044A01036|4.1|.65|18|13
M&M|Mahindra & Mahindra|Auto|500520|INE101A01026|4.1|1.1|20|18
AXISBANK|Axis Bank|Banking|532215|INE238A01034|3.7|1.2|19|11
ULTRACEMCO|UltraTech Cement|Industrials|532538|INE481G01011|3.5|.95|17|12
TITAN|Titan Company|Consumer|500114|INE280A01028|3.2|.9|19|15
NTPC|NTPC|Utilities|532555|INE733E01010|3.3|.85|16|12
ONGC|Oil & Natural Gas Corporation|Energy|500312|INE213A01029|3|1.0|22|9
POWERGRID|Power Grid Corporation of India|Utilities|532898|INE752E01010|2.7|.7|14|11
COALINDIA|Coal India|Energy|533278|INE522F01014|2.5|.85|20|10
JSWSTEEL|JSW Steel|Metals|500228|INE019A01038|2.6|1.25|22|14
ASIANPAINT|Asian Paints|Consumer|500820|INE021A01026|2.4|.7|18|7
TATASTEEL|Tata Steel|Metals|500470|INE081A01020|2.1|1.35|23|12
GRASIM|Grasim Industries|Industrials|500300|INE047A01021|1.9|1.05|17|13
WIPRO|Wipro|IT|507685|INE075A01022|2.6|.85|19|8
EICHERMOT|Eicher Motors|Auto|505200|INE066A01021|1.8|.9|21|13
HINDALCO|Hindalco Industries|Metals|500440|INE038A01020|1.7|1.35|23|14
DLF|DLF|Realty|532868|INE271C01023|1.7|1.35|26|15
PIDILITIND|Pidilite Industries|Consumer|500331|INE318A01026|1.5|.65|17|12
DIVISLAB|Divi's Laboratories|Pharma|532488|INE361B01024|1.7|.65|23|15
TECHM|Tech Mahindra|IT|532755|INE669C01036|1.5|.95|21|9
BRITANNIA|Britannia Industries|FMCG|500825|INE216A01030|1.3|.55|16|10
TRENT|Trent|Consumer|500251|INE849A01020|1.6|1.0|30|24
CIPLA|Cipla|Pharma|500087|INE059A01026|1.2|.6|19|11
BPCL|Bharat Petroleum Corporation|Energy|500547|INE029A01011|1.3|1.05|24|9
TATAPOWER|Tata Power Company|Utilities|500400|INE245A01021|1.2|1.15|26|17
GAIL|GAIL (India)|Utilities|532155|INE129A01019|1.2|.95|20|9
APOLLOHOSP|Apollo Hospitals Enterprise|Pharma|508869|INE437A01024|1.1|.8|22|16
HAVELLS|Havells India|Industrials|517354|INE176B01034|.9|.9|19|12
HEROMOTOCO|Hero MotoCorp|Auto|500182|INE158A01026|1.1|.85|19|7
GODREJPROP|Godrej Properties|Realty|533150|INE484J01027|.7|1.35|30|15
DABUR|Dabur India|FMCG|500096|INE016A01026|.8|.55|16|7
LUPIN|Lupin|Pharma|500257|INE326A01037|.9|.7|24|10
OBEROIRLTY|Oberoi Realty|Realty|533273|INE093I01010|.6|1.2|27|14
FEDERALBNK|Federal Bank|Banking|500469|INE171A01029|.55|1.15|21|13
SAIL|Steel Authority of India|Metals|500113|INE114A01011|.55|1.45|30|8
NMDC|NMDC|Metals|526371|INE584A01023|.6|1.2|26|11
ARVMICRO|Aravalli Micro Tools (fictional)|Industrials|||.004|.6|48|22
KONKANSH|Konkan Shipping (fictional)|Industrials|||.01|.9|40|-4
DECCANEV|Deccan EV Systems (fictional)|Auto|||.03|1.3|45|30`;

/* id|name|group|region|annual drift %|loadings g,i,energy,precious,industrial,usd|own vol % */
const MKTROWS=`SPX|S&P 500|idx|USA|11|1,0,0,0,0,0|3
IXIC|Nasdaq Composite|idx|USA|14|1.25,0,0,0,0,0|7
DJI|Dow Jones|idx|USA|9|.9,0,0,0,0,0|4
FTSE|FTSE 100|idx|UK|5|.7,0,.15,0,.1,0|6
DAX|DAX|idx|Germany|8|.95,0,0,0,0,0|8
CAC|CAC 40|idx|France|7|.95,0,0,0,0,0|7
N225|Nikkei 225|idx|Japan|10|.8,0,0,0,0,.4|13
HSI|Hang Seng|idx|Hong Kong|1|.7,0,0,0,.15,-.2|17
SSEC|Shanghai Composite|idx|China|2|.3,0,0,0,.15,0|14
CSI300|CSI 300|idx|China|3|.35,0,0,0,.15,0|15
NIFTY50|NIFTY 50|idx|India|11.5|.55,1,0,0,0,0|1
SENSEX|SENSEX|idx|India|11.3|.55,.98,0,0,0,0|1.4
ASX|ASX 200|idx|Australia|5|.65,0,0,0,.2,0|7
KOSPI|KOSPI|idx|South Korea|6|.9,0,0,0,.1,-.2|11
NEXT50|NIFTY Next 50|ind|India|13|.6,1.1,0,0,0,0|5
NIFTY100|NIFTY 100|ind|India|11.7|.55,1.01,0,0,0,0|1.2
NIFTY200|NIFTY 200|ind|India|12|.56,1.02,0,0,0,0|1.6
NIFTY500|NIFTY 500|ind|India|12.3|.56,1.03,0,0,0,0|2.2
MID100|NIFTY Midcap 100|ind|India|15|.62,1.15,0,0,0,0|7
SMALL100|NIFTY Smallcap 100|ind|India|14|.7,1.25,0,0,0,0|10
BSE500|BSE 500|ind|India|12.2|.56,1.03,0,0,0,0|2
BRENT|Brent crude|com|Energy|3|.4,0,1,0,.1,-.2|7
WTI|WTI crude|com|Energy|2.5|.4,0,1,0,.1,-.2|9
NATGAS|Natural gas|com|Energy|1|0,0,.5,0,0,0|48
GOLD|Gold|com|Precious metals|11|-.1,0,0,1,0,-.5|3
SILVER|Silver|com|Precious metals|10|.2,0,0,1.6,.3,-.5|14
PLAT|Platinum|com|Precious metals|3|.3,0,0,.8,.4,-.4|16
PALL|Palladium|com|Precious metals|1|.4,0,0,.6,.5,-.3|28
COPPER|Copper|com|Industrial metals|7|.4,0,0,0,1,-.4|7
ALUM|Aluminium|com|Industrial metals|4|.3,0,.1,0,.9,-.3|9
ZINC|Zinc|com|Industrial metals|3|.3,0,0,0,1,-.3|12
NICKEL|Nickel|com|Industrial metals|1|.3,0,0,0,1.1,-.2|22
LEAD|Lead|com|Industrial metals|1|.2,0,0,0,.8,-.2|11
WHEAT|Wheat|com|Agriculture|1|0,0,.15,0,0,-.3|25
CORN|Corn|com|Agriculture|1|0,0,.2,0,0,-.3|22
SOY|Soybeans|com|Agriculture|1|0,0,.15,0,0,-.3|18
COTTON|Cotton|com|Agriculture|1|.2,0,.1,0,0,-.3|22
USDINR|USD/INR|fx|Currency|3|-.05,-.08,0,0,0,.45|2.4
EURUSD|EUR/USD|fx|Currency|0|.05,0,0,0,0,-1|2.5
GBPUSD|GBP/USD|fx|Currency|-.5|.1,0,0,0,0,-.95|4
USDJPY|USD/JPY|fx|Currency|2.5|.1,0,0,0,0,.8|7
DXY|Dollar index|fx|Currency|.4|0,0,0,0,0,1|1
BTC|Bitcoin|dig|Digital assets|38|1.1,0,0,.4,0,-.5|58
ETH|Ethereum|dig|Digital assets|30|1.4,0,0,.4,0,-.5|70
GOVBOND|Indian government bonds|bond|India|7.2|0,.02,0,.02,0,-.03|3.6`;
const SECIDX={Banking:'NIFTY Bank',IT:'NIFTY IT',Auto:'NIFTY Auto',Pharma:'NIFTY Pharma',Metals:'NIFTY Metal',FMCG:'NIFTY FMCG',Realty:'NIFTY Realty',Energy:'NIFTY Energy'};

/* code|name|class|group|market series|quote: USD, a second series, or blank for rupees|house weight in the equilibrium prior|holding cost % a year */
const ASSETROWS=`GOLD|Gold|Commodity|Commodities|GOLD|USD|9|.6
SILVER|Silver|Commodity|Commodities|SILVER|USD|1.5|.8
PLATINUM|Platinum|Commodity|Commodities|PLAT|USD|.4|.9
PALLADIUM|Palladium|Commodity|Commodities|PALL|USD|.2|.9
BRENT|Brent crude|Commodity|Commodities|BRENT|USD|1.5|3.5
NATGAS|Natural gas|Commodity|Commodities|NATGAS|USD|.4|9
COPPER|Copper|Commodity|Commodities|COPPER|USD|1|1.5
ALUMINIUM|Aluminium|Commodity|Commodities|ALUM|USD|.5|1.8
ZINC|Zinc|Commodity|Commodities|ZINC|USD|.3|1.8
WHEAT|Wheat|Commodity|Commodities|WHEAT|USD|.3|3
CORN|Corn|Commodity|Commodities|CORN|USD|.3|3
COTTON|Cotton|Commodity|Commodities|COTTON|USD|.2|3
USDINR|US dollar against rupee|Currency|Currencies|USDINR||2|0
EURINR|Euro against rupee|Currency|Currencies|EURUSD|USDINR|1|0
GBPINR|Pound against rupee|Currency|Currencies|GBPUSD|USDINR|.5|0
JPYINR|Yen against rupee|Currency|Currencies|USDJPY|USDINR|.5|0
SP500|S&P 500 fund|World equity|World equity|SPX|USD|14|.3
NASDAQ|Nasdaq fund|World equity|World equity|IXIC|USD|8|.4
JAPAN|Nikkei 225 fund|World equity|World equity|N225|JPYINR0|2|.4
GERMANY|DAX fund|World equity|World equity|DAX|EURINR0|2|.4
CHINA|CSI 300 fund|World equity|World equity|CSI300|USD|2|.7
MIDCAP|NIFTY Midcap 100 fund|Index fund|Index funds|MID100||4|.3
SMALLCAP|NIFTY Smallcap 100 fund|Index fund|Index funds|SMALL100||2|.4
GSEC|Indian government bond fund|Bond|Bonds|GOVBOND||18|.15
BITCOIN|Bitcoin|Digital asset|Digital assets|BTC|USD|.8|.3
ETHER|Ethereum|Digital asset|Digital assets|ETH|USD|.3|.3`;
const corr0=(r,b)=>{let x=0,y=0,p=0,q=0,n=r.length;for(let t=0;t<n;t++){x+=r[t];y+=b[t]}x/=n;y/=n;for(let t=0;t<n;t++){p+=(r[t]-x)*(b[t]-y);q+=(b[t]-y)**2}return p/q};
const CLASSES=['Equity','Index fund','World equity','Bond','Commodity','Currency','Digital asset'];
/* On the hosted site the market comes from the API (see boot.js). Otherwise it is generated here. */
const MARKET=globalThis.QE?.market||(()=>{
  const R=rng(20261222),T=NDAY,sq=Math.sqrt(252),F={},names=['g','i','en','pm','im','fx'],vols=[15,11,32,14,18,7];
  let h=0;const reg=Array.from({length:T},()=>Math.exp((h=.985*h+.09*R.n())));
  const mk=v=>Float64Array.from({length:T},(_,t)=>v/100/sq*reg[t]*R.n());
  names.forEach((n,k)=>F[n]=mk(vols[k]));
  for(let t=1480;t<1512;t++){F.g[t]-=.0085;F.i[t]-=.006;F.en[t]-=.012}          // one crash
  for(let t=1512;t<1640;t++){F.g[t]+=.0019;F.i[t]+=.0014}
  for(let t=560;t<640;t++){F.i[t]-=.0013;F.fx[t]+=.0006}                         // one slow slide
  const sec={};SECTORS.forEach((s,k)=>sec[s]=mk([10,14,13,8,12,12,17,9,10,19,10,14][k]));
  const fix=(x,cagr)=>{let m=0;for(const v of x)m+=v;m=m/T-Math.log(1+cagr/100)/252;return x.map(v=>Math.exp(v-m)-1)};
  const S={};
  for(const l of MKTROWS.split('\n')){const[id,n,group,region,d,ld,own]=l.split('|'),L=ld.split(',').map(Number),e=mk(+own);
    S[id]={id,n,group,region,r:fix(Float64Array.from({length:T},(_,t)=>names.reduce((a,f,k)=>a+L[k]*F[f][t],e[t])),+d)}}
  const ind=t=>.55*F.g[t]+F.i[t];
  [['Banking',12],['IT',11],['Auto',12.5],['Pharma',11.5],['Metals',12],['FMCG',9],['Realty',14],['Energy',11]].forEach(([s,d])=>{const e=mk(2);
    S['S_'+s]={id:'S_'+s,n:SECIDX[s],group:'ind',region:'India',sector:s,r:fix(Float64Array.from({length:T},(_,t)=>ind(t)*(s=='FMCG'||s=='Pharma'?.65:s=='IT'?.8:1.1)+sec[s][t]+e[t]),d)}});
  {const e=mk(1.5);S.S_FIN={id:'S_FIN',n:'NIFTY Financial Services',group:'ind',region:'India',r:fix(Float64Array.from({length:T},(_,t)=>ind(t)*1.08+.9*sec.Banking[t]+e[t]),12.4)}}
  const mix=(a,b,f)=>Float64Array.from(a.r,(v,t)=>(1+v)*(1+b.r[t])-1+(f||0));
  S.GOLDINR={id:'GOLDINR',n:'Gold spot in INR',group:'x',r:mix(S.GOLD,S.USDINR)};
  S.GOLDETF={id:'GOLDETF',n:'Gold ETF, after costs',group:'x',r:mix(S.GOLD,S.USDINR,-.0075/252)};
  S.GOLDDOM={id:'GOLDDOM',n:'Domestic bullion',group:'x',r:(()=>{const e=mk(2.2);return mix(S.GOLD,S.USDINR).map((v,t)=>v+e[t]-(t?e[t-1]:0))})()};
  const stocks=STOCKROWS.split('\n').map((l,k)=>{
    const[s,n,sc,bse,isin,sz,b,own,d]=l.split('|'),q=rng(900+k*17),e=mk(+own),beta=+b,cap=+sz*1.05e5;
    const val={Banking:16,IT:26,Energy:13,FMCG:48,Auto:25,Pharma:33,Metals:14,Industrials:36,Utilities:17,Realty:45,Consumer:58,Telecom:40}[sc];
    const env={Banking:66,IT:74,Energy:41,FMCG:60,Auto:55,Pharma:57,Metals:38,Industrials:48,Utilities:43,Realty:50,Consumer:58,Telecom:59}[sc];
    const co={Banking:3,IT:6,Energy:240,FMCG:28,Auto:22,Pharma:35,Metals:410,Industrials:150,Utilities:620,Realty:30,Consumer:18,Telecom:45}[sc];
    const none=['OBEROIRLTY','SAIL','DIVISLAB','FEDERALBNK','ARVMICRO','KONKANSH','DECCANEV'].includes(s);
    const roe=q.r(9,28),o={s,n,sec:sc,bse,isin,cap,beta,size:sz>=2?'Large':sz>=.7?'Mid':'Small',
      r:fix(Float64Array.from({length:T},(_,t)=>beta*ind(t)+.85*sec[sc][t]+e[t]),+d),
      pe:val*q.r(.7,1.35),pb:val*q.r(.7,1.2)*roe/100,ev:val*q.r(.42,.66),roe,roce:roe*q.r(.85,1.35),de:sc=='Banking'?null:Math.max(0,q.r(-.2,1.5)),dy:q.r(.2,sc=='Energy'||sc=='Utilities'?5:2),
      prom:['HDFCBANK','ICICIBANK','ITC','LT','AXISBANK','FEDERALBNK'].includes(s)?0:q.r(38,73),adv:s=='ARVMICRO'?.04:Math.max(12,sz*q.r(90,170)),
      E:none?null:Math.round(Math.min(94,env+q.r(-11,13))),So:none?null:Math.round(q.r(44,84)),G:none?null:Math.round(q.r(48,88)),co2:none?null:co*q.r(.7,1.3),
      grow:q.r(.04,.17),margin:q.r(.07,.24),hist:NDAY,flag:''};
    if(s=='ARVMICRO')o.flag='Illiquid';if(s=='KONKANSH')o.flag='Suspended';if(s=='DECCANEV'){o.flag='Short history';o.hist=190}
    return o});
  S.EURINR0={id:'EURINR0',n:'EUR/INR',group:'h',r:mix(S.EURUSD,S.USDINR)};S.JPYINR0={id:'JPYINR0',n:'JPY/INR',group:'h',r:S.USDINR.r.map((v,t)=>(1+v)/(1+S.USDJPY.r[t])-1)};
  /* everything else that can be held. Returns are in rupees after a yearly holding cost (roll, storage, fees). */
  const assets=ASSETROWS.split('\n').map(l=>{const[s,n,cls,sec,a,b,cap,carry]=l.split('|'),k=+carry/100/252,U=S.USDINR.r,A=S[a].r,B=b&&b!='USD'?S[b].r:null;
    const over=b=='USD'||(cls=='World equity'),loc=over?A.map(v=>v-k):null,r=over?loc.map((v,t)=>(1+v)*(1+(B||U)[t])-1):B?A.map((v,t)=>s=='JPYINR'?(1+B[t])/(1+v)-1:(1+v)*(1+B[t])-1):A.map(v=>v-k);
    return{s,n,cls,sec,bse:'',isin:'',cap:+cap*1e5,carry:+carry,size:'Large',beta:corr0(r,S.NIFTY50.r),r,loc,E:null,So:null,G:null,co2:null,pe:null,pb:null,ev:null,roe:null,roce:null,de:null,dy:0,prom:null,adv:null,flag:''}});
  stocks.forEach(x=>x.cls='Equity');
  const q=rng(77),flow=Array.from({length:20},(_,t)=>{const f=q.n()*2600-300;return{d:DATES[T-20+t],fii:f,dii:-f*.7+q.n()*900+500}});
  return{S,stocks,assets,flow}})();

const CURVES={x:['3M','6M','1Y','2Y','3Y','5Y','7Y','10Y','15Y','30Y'],India:[5.6,5.7,5.8,5.95,6.1,6.3,6.5,6.6,6.85,7.1],USA:[3.8,3.75,3.7,3.65,3.7,3.8,3.95,4.1,4.4,4.7]};
const MACRO=[['GDP growth, y/y','7.0%','6.8%','Quarterly','MOSPI'],['CPI inflation, y/y','3.1%','2.9%','Monthly','MOSPI'],['Policy repo rate','5.50%','5.50%','Per meeting','RBI'],['Index of industrial production, y/y','4.2%','3.6%','Monthly','MOSPI'],['Current account, % of GDP','−1.0%','−0.8%','Quarterly','RBI'],['US policy rate, upper bound','3.75%','4.00%','Per meeting','FRED']];
const NEWSCAT=['Indian markets','Global economy','Central banks','Corporate earnings','Mergers and acquisitions','IPOs','Commodities and metals','Geopolitics','Technology and AI'];
/* category|headline|summary|links  (sector:X, mkt:ID) */
const NEWS=`2|Policy rate held; liquidity guidance turns neutral|Banks reprice deposits with a lag, so margins feel a hold later than bond yields do.|sector:Banking,mkt:GOVBOND
0|Midcaps outrun large caps for a third week|Breadth narrowed as the index rose: a few names carried the move.|mkt:MID100,mkt:NIFTY50
6|Gold firms as the dollar softens|Rupee gold moved less than dollar gold, because the rupee strengthened too.|mkt:GOLD,mkt:USDINR
3|Large IT exporters guide to flat constant-currency growth|Reported growth may still look better if the rupee weakens. Separate the two.|sector:IT,mkt:USDINR
4|Two regional cement makers agree an all-share merger|The spread to deal terms implies the market sees regulatory risk.|sector:Industrials
7|Shipping rerouted after a strait closure|Longer voyages raise freight and crude landed costs for importers.|mkt:BRENT,sector:Energy
5|Specialty chemicals issuer files a draft prospectus|Most of the raise is an offer for sale, so little cash reaches the business.|sector:Consumer
8|Cloud providers raise spending on AI data centres|Power demand is the second-order effect: utilities and copper, not only chips.|sector:Utilities,mkt:COPPER
1|US payrolls slow while wages stay firm|The curve steepened. Emerging-market flows tend to follow the long end.|mkt:SPX,mkt:DXY
6|Copper inventories fall to a multi-month low|Indian metal producers track the dollar price, then the rupee.|mkt:COPPER,sector:Metals
0|Foreign funds sell, domestic funds absorb|Net flow was near zero, yet sector leadership changed.|mkt:NIFTY50,sector:Banking
2|Bond auction clears above the market yield|A weak auction lifts discount rates for every long-duration asset.|mkt:GOVBOND,sector:Realty`.split('\n').map((l,k)=>{const[c,h,b,x]=l.split('|');return{c:+c,h,b,x:x.split(','),d:DATES[NDAY-1-(k>>1)]}});
const DEALS=[['Aravalli Cement','Konkan Grinding','Industrials','All share',4200,412,386,'Regulator review'],['Nilgiri Diagnostics','Malwa Labs','Pharma','Cash',1850,268,263,'Shareholder vote'],['Sutlej Power','Thar Solar Parks','Utilities','Cash and share',6900,155,139,'Announced'],['Vindhya Finance','Satpura Microcredit','Banking','All share',2300,96,95.2,'Closing'],['Godavari Foods','Coastal Snacks','FMCG','Cash',740,540,540,'Completed']];
const IPOS=[['Satpura Specialty Chemicals','Mainboard','Draft filed',1200,70,null,null,null,null],['Yamuna Logistics','Mainboard','Open',860,35,[214,225],3.4,1.2,2.6],['Kaveri Robotics','SME','Open',48,0,[92,97],1.1,6.8,9.4],['Chambal Housing Finance','Mainboard','Allotment',2100,55,[410,432],21.5,3.1,14.2],['Periyar Medtech','Mainboard','Listed',640,20,[318,335],48.2,7.9,33.0]];
if(typeof module!='undefined')module.exports={CLASSES,CURVES,MACRO,MARKET,DATES,SECTORS,rng,NDAY};
