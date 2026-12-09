import {randomBytes} from 'node:crypto';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import {effectiveMerchantStatus,featuresOf} from './MerchantService.js';
import {scopeFromUser,companyVisible} from './scope.js';
import {twoFactorRequired} from './twoFactor.js';

const bool=(value,fallback)=>value===undefined||value===null||value===''?fallback:/^(1|true|yes|on)$/i.test(String(value));
export const authRequired=(env=process.env)=>bool(env.AUTH_REQUIRED,true);
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const deny=(res,status,code,message)=>res.status(status).json({error:message,code});

// Sessions: express-session with the connect-pg-simple PostgreSQL store (table
// leadgen.workspace_sessions from migration 066). Cookie is httpOnly + SameSite=Lax.
export function createSessionMiddleware({pool,env=process.env,store=null}={}){
  const PgStore=connectPgSimple(session);
  let secret=String(env.SESSION_SECRET||'').trim();
  if(!secret){
    secret=randomBytes(32).toString('hex');
    if(authRequired(env))console.warn(JSON.stringify({event:'SESSION_SECRET_MISSING',detail:'Sessions end when the service restarts; set SESSION_SECRET in .env'}));
  }
  const secure=String(env.SESSION_COOKIE_SECURE||'auto').toLowerCase();
  return session({
    name:'sim.sid',secret,resave:false,saveUninitialized:false,rolling:true,
    store:store||new PgStore({pool,schemaName:'leadgen',tableName:'workspace_sessions',createTableIfMissing:false,pruneSessionInterval:900}),
    cookie:{httpOnly:true,sameSite:'lax',secure:secure==='auto'?'auto':bool(secure,false),
      maxAge:Math.max(3600,Number(env.SESSION_MAX_AGE_HOURS||72)*3600)*1000}
  });
}

// Requests a merchant may make. Everything else under /api is SIM-only (403 ADMIN_REQUIRED).
export const MERCHANT_ROUTES=[
  ['GET',`^/api/auth/me$`],['POST',`^/api/auth/(login|logout|password)$`],['POST',`^/api/auth/2fa/(verify|setup|enable|disable|recovery-codes)$`],
  ['GET',`^/api/merchant/(onboarding|profile|mailbox|mailbox/presets|mailbox/deliverability|scope)$`],
  ['PATCH',`^/api/merchant/profile$`],['PUT',`^/api/merchant/(mailbox|scope|auto-first-touch)$`],['POST',`^/api/merchant/mailbox/(test-connection|test-email|resume-sending)$`],
  ['POST',`^/api/feedback$`],
  ['GET',`^/api/(opportunities|opportunity-pool/summary|metrics|leads|export/leads|markets|category-scopes/current)$`],
  ['GET',`^/api/opportunities/${UUID}/decision-history$`],
  ['GET',`^/api/leads/${UUID}(/(decision-makers|contact-routes))?$`],
  ['GET',`^/api/companies/${UUID}/(score|score-history|customer-match|customer-match-history|lifecycle-history|cooperation-feasibility|category-procurement-matches|buyer-business-model|commercial-product-fit|product-opportunities)$`],
  ['GET',`^/api/crm/(pipeline|tasks|followup-drafts|key-customers|reports|reminder-rules|reminder-rules/preview|email-stats|exchange-rates)$`],['PUT',`^/api/crm/(reminder-rules|exchange-rates)$`],['GET',`^/api/crm/companies/${UUID}/deal$`],['PUT',`^/api/crm/companies/${UUID}/deal$`],['GET',`^/api/crm/companies/${UUID}/timeline$`],
  ['POST',`^/api/crm/opportunities/${UUID}/(stage|activities)$`],['POST',`^/api/crm/tasks$`],['PATCH',`^/api/crm/tasks/${UUID}$`],
  // 083: quotes and PIs, seller details, WhatsApp chat numbers, WeCom group notifications.
  ['GET',`^/api/crm/(quotes|seller-profile|group-notify)$`],['PUT',`^/api/crm/(seller-profile|group-notify)$`],['DELETE','^/api/crm/group-notify$'],['POST','^/api/crm/group-notify/test$'],
  ['GET',`^/api/crm/companies/${UUID}/(quotes|chat-numbers)$`],['POST',`^/api/crm/companies/${UUID}/quotes$`],
  ['GET',`^/api/crm/quotes/${UUID}(/(print|xlsx))?$`],['PUT',`^/api/crm/quotes/${UUID}$`],['POST',`^/api/crm/quotes/${UUID}/(issue|status|revise|pi)$`],
  ['POST',`^/api/crm/replies/${UUID}/review$`],['POST',`^/api/crm/followup-drafts/${UUID}/decision$`],
  ['GET',`^/api/outreach/(inbox|operations-summary)$`],['GET',`^/api/outreach/threads/${UUID}$`],
  ['GET',`^/api/research/batches(/options|/${UUID})?$`],['POST',`^/api/research/batches(/preview)?$`],
  ['GET',`^/api/research/jobs(/${UUID}(/results)?)?$`],
  ['POST',`^/api/research/(batches|jobs)/${UUID}/cancel$`],
  // B1/B2: manual companies, manual first-touch drafts and first-touch test sends.
  ['GET',`^/api/manual-companies(/options|/first-touch-drafts|/export|/${UUID})?$`],['POST','^/api/manual-companies$'],['POST','^/api/manual-companies/import/(preview|check|commit)$'],['GET','^/api/manual-companies/import/runs$'],
  ['POST',`^/api/manual-companies/${UUID}/(contacts|activities|stage|first-touch-drafts)$`],
  ['POST',`^/api/manual-companies/first-touch-drafts/${UUID}/decision$`],
  ['GET','^/api/first-touch/test-sends$'],['POST','^/api/first-touch/test-sends(/preview)?$'],
  // B7/B9: the merchant's own API keys and translation suggestions.
  ['GET','^/api/merchant/provider-credentials$'],
  ['PUT','^/api/merchant/provider-credentials/(tavily|exa|brave|dataforseo|hunter|importyeti|llm)$'],
  ['POST','^/api/merchant/provider-credentials/(tavily|exa|brave|dataforseo|hunter|importyeti|llm)/(test|revoke)$'],
  // 084: online payment (plans, start a checkout, poll its result) and business-card scan.
  ['GET','^/api/merchant/billing$'],['POST','^/api/merchant/billing/checkout$'],['GET',`^/api/merchant/billing/checkouts/${UUID}$`],
  ['POST','^/api/manual-companies/card-scan$'],
  ['GET','^/api/signals/(categories)$'],['GET',`^/api/signals/companies/${UUID}$`],['POST',`^/api/signals/companies/${UUID}/(website|imports)$`],['POST','^/api/signals/(websites|market-ranking)$'],
  ['POST','^/api/translate$'],['GET','^/api/translate/languages$'],
  // Batch 3: the merchant's own model-assist switch and review queue (own work only, enforced in llm/router.js).
  ['GET','^/api/merchant/model-assist(/review)?$'],['PUT','^/api/merchant/model-assist$'],
  ['POST',`^/api/merchant/model-assist/review/${UUID}$`]
].map(([method,pattern])=>[method,new RegExp(pattern,'i')]);
export const merchantRouteAllowed=(method,path)=>MERCHANT_ROUTES.some(([m,re])=>(m===method||(m==='GET'&&method==='HEAD'))&&re.test(path));

// Paths that never need a session: health, login, the public trial application (migration 082),
// provider webhooks and internal-token jobs.
// The second sign-in step (2fa/verify) runs before the session has a user (twoFactor.js).
const PUBLIC=/^\/api\/(health$|auth\/(login|logout|me|2fa\/verify)$|merchant-applications$|webhooks\/|internal\/)/;
// Writes an expired (read-only) merchant may still make.
// An expired merchant can still pay online to reopen the account (migration 084).
const READ_ONLY_EXEMPT=/^\/api\/(auth\/(logout|password)|feedback|merchant\/billing\/checkout)$/;
const PASSWORD_CHANGE_EXEMPT=/^\/api\/auth\/(me|logout|password)$/;
// The administrator sets up two-step sign-in before anything else (after the temporary password).
const TWO_FACTOR_SETUP_EXEMPT=/^\/api\/auth\/(me|logout|password|2fa\/(setup|enable))$/;

// Gate for /api. Attaches req.workspaceUser / req.workspaceScope / req.managementUser.
// With AUTH_REQUIRED=false (tests, local development) the previous behaviour stays:
// DPV_WORKSPACE_ACTOR is the identity and every request has SIM (admin) scope.
export function createWorkspaceGate({merchants,env=process.env,pool}){
  const required=authRequired(env);
  return async function workspaceGate(req,res,next){
    if(!req.path.startsWith('/api/'))return next();
    try{
      const userId=req.session?.userId;
      let user=userId?await merchants.findUserById(userId):null;
      if(user?.disabled_at)user=null;
      let merchant=null;
      if(user?.merchant_id){
        merchant=await merchants.getMerchant(user.merchant_id);
        if(effectiveMerchantStatus(merchant)==='DISABLED'){
          req.session?.destroy?.(()=>{});
          if(PUBLIC.test(req.path))return next();
          return deny(res,401,'AUTH_REQUIRED','Sign in required');
        }
      }
      if(user){
        req.workspaceUser=user;req.workspaceMerchant=merchant;
        req.workspaceScope=scopeFromUser(user,req.query);
        // Business services keep their existing role checks: signed-in users act as management
        // inside their own scope; SIM-only routes are blocked below for merchants.
        req.managementUser=Object.freeze({identity:user.email,role:'MANAGEMENT',workspace_role:user.role,merchant_id:user.merchant_id||null});
      }
      if(PUBLIC.test(req.path))return next();
      if(!user){
        if(!required)return next();
        return deny(res,401,'AUTH_REQUIRED','Sign in required');
      }
      if(user.must_change_password&&!PASSWORD_CHANGE_EXEMPT.test(req.path))return deny(res,403,'PASSWORD_CHANGE_REQUIRED','Change the temporary password first');
      if(twoFactorRequired(user,env)&&!user.totp_enabled_at&&!TWO_FACTOR_SETUP_EXEMPT.test(req.path))
        return deny(res,403,'TWO_FACTOR_SETUP_REQUIRED','Set up two-step sign-in first');
      if(user.role!=='MERCHANT')return next();
      const method=req.method.toUpperCase();
      if(!merchantRouteAllowed(method,req.path))return deny(res,403,'ADMIN_REQUIRED','This function is available to the SIM administrator only');
      const status=effectiveMerchantStatus(merchant);
      if(method!=='GET'&&method!=='HEAD'&&status==='EXPIRED'&&!READ_ONLY_EXEMPT.test(req.path))
        return deny(res,403,'MERCHANT_READ_ONLY','The trial has ended; contact SIM to continue');
      const features=featuresOf(merchant);
      // Creating research needs the feature; cancelling an own batch stays possible when it is off.
      if(method==='POST'&&/^\/api\/research\/batches(\/preview)?$/.test(req.path)&&!features.research)
        return deny(res,403,'MERCHANT_FEATURE_DISABLED','Customer search is not enabled for this account');
      if(method==='PUT'&&req.path==='/api/merchant/auto-first-touch'&&req.body?.enabled===true&&!features.email)
        return deny(res,403,'MERCHANT_FEATURE_DISABLED','Email sending is not enabled for this account');
      if(method==='POST'&&/^\/api\/(crm\/followup-drafts\/[^/]+\/decision|merchant\/mailbox\/test-email|manual-companies\/first-touch-drafts\/[^/]+\/decision|first-touch\/test-sends(\/preview)?)$/.test(req.path)&&!features.email)
        return deny(res,403,'MERCHANT_FEATURE_DISABLED','Email sending is not enabled for this account');
      // Company detail routes: the id must be one of the merchant's companies.
      const company=req.path.match(new RegExp(`^/api/(?:leads|companies)/(${UUID})`,'i'))?.[1];
      if(company&&!await companyVisible(pool,req.workspaceScope,company))return deny(res,404,'COMPANY_NOT_FOUND','Company not found');
      const snapshot=req.path.match(new RegExp(`^/api/opportunities/(${UUID})/`,'i'))?.[1];
      if(snapshot){
        const row=(await pool.query('SELECT company_id FROM leadgen.business_opportunity_decision_snapshots WHERE id=$1',[snapshot])).rows[0];
        if(!row||!await companyVisible(pool,req.workspaceScope,row.company_id))return deny(res,404,'OPPORTUNITY_NOT_FOUND','Opportunity not found');
      }
      return next();
    }catch(error){return next(error);}
  };
}

export const requireAdmin=(req,res,next)=>{
  if(req.workspaceUser&&req.workspaceUser.role!=='ADMIN')return deny(res,403,'ADMIN_REQUIRED','This function is available to the SIM administrator only');
  next();
};
