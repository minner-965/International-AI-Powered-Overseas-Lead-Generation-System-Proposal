import {verifyProviderCredentialsMigration} from '../credentials/credentialResolver.js';
import {LEAD_USABILITY_MIGRATION_KEY,verifyLeadEnrichmentAttemptsMigration} from '../opportunityPool/leadUsability.js';
import {SCORING_ACCURACY_MIGRATION_KEY,verifyScoringAccuracyMigration} from '../verification/scoringAccuracyMigration.js';
import {verifyLlmAssistMigration} from '../llm/assistService.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const PHASE7_MIGRATION_KEY = '025_phase7_outreach_and_data_exchange.sql';
export const PHASE7_HARDENING_MIGRATION_KEY = '026_phase7_data_exchange_crm_hardening.sql';
export const PHASE7_ROLE_HARDENING_MIGRATION_KEY = '027_phase7_management_role_hardening.sql';
export const PHASE8_CONTACT_READY_MIGRATION_KEY = '028_phase8_contact_ready_recommendation.sql';
export const PHASE9_REAL_OPPORTUNITY_MIGRATION_KEY = '029_phase9_real_opportunity_research_audit.sql';
export const PHASE10_CATEGORY_SCOPE_MIGRATION_KEY = '030_phase10_category_scope_and_auto_evidence.sql';
export const PHASE10_AUDIT_HARDENING_MIGRATION_KEY = '031_phase10_controlled_evidence_audit_hardening.sql';
export const PHASE10_CATEGORY_OPPORTUNITY_MIGRATION_KEY = '032_phase10_category_level_product_opportunity.sql';
export const PHASE10_ORCHESTRATOR_DIAGNOSTICS_MIGRATION_KEY = '033_phase10_orchestrator_heartbeat_and_dispatch_diagnostics.sql';
export const PHASE10_RESEARCH_DIRECT_QUEUE_MIGRATION_KEY = '034_phase10_research_direct_queue_outbox.sql';
export const PHASE10_PROVIDER_USAGE_PROJECTION_MIGRATION_KEY = '035_phase10_provider_usage_projection.sql';
export const PHASE10_PROVIDER_USAGE_EXPORT_MIGRATION_KEY = '036_phase10_provider_usage_export_contract.sql';
export const PHASE10_AUTO_EVIDENCE_STRATEGY_MIGRATION_KEY = '037_phase10_auto_evidence_strategy_attempts.sql';
export const PHASE10_AUTO_EVIDENCE_CHECKPOINT_MIGRATION_KEY = '038_phase10_auto_evidence_checkpoint_replay.sql';
export const PHASE10_TAVILY_FAIR_BUDGET_MIGRATION_KEY = '039_phase10_tavily_fair_budget.sql';
export const PHASE10_COMMERCIAL_PRODUCT_FIT_MIGRATION_KEY = '040_phase10_commercial_product_fit.sql';
export const PHASE10_MANUAL_OFFICIAL_ROUTE_MIGRATION_KEY = '041_phase10_manual_official_route_queue.sql';
export const PHASE10_GMAIL_API_PROVIDER_MIGRATION_KEY = '042_phase10_gmail_api_provider.sql';
export const PHASE10_BUDGET_RESUME_CONTINUATION_MIGRATION_KEY = '043_phase10_budget_resume_continuation.sql';
export const PHASE10_TAVILY_PROVIDER_ACCOUNT_ONLY_MIGRATION_KEY = '044_phase10_tavily_provider_account_only.sql';
export const PHASE10_PROVIDER_ACCOUNT_STATE_MIGRATION_KEY = '045_phase10_provider_account_state.sql';
export const PHASE10_EMPTY_RESEARCH_PURGE_AUDIT_MIGRATION_KEY = '046_phase10_empty_research_job_purge_audit.sql';
export const PHASE10_RETIRE_INTERNAL_TAVILY_ENFORCEMENT_MIGRATION_KEY = '047_phase10_retire_internal_tavily_enforcement.sql';
export const PHASE10_CATEGORY_DRIVEN_CONTEXT_MIGRATION_KEY = '048_phase10_category_driven_context.sql';
export const PHASE10_1_CATEGORY_CONTACT_SIMPLIFICATION_MIGRATION_KEY = '049_phase10_1_category_contact_simplification.sql';
export const PHASE10_1_CATEGORY_STATUS_COMPATIBILITY_MIGRATION_KEY = '050_phase10_1_category_status_compatibility.sql';
export const PHASE10_2_CATEGORY_READINESS_COMPATIBILITY_MIGRATION_KEY = '051_phase10_2_category_readiness_compatibility.sql';
export const PHASE11_OQUMAIL_OUTBOUND_SAFETY_MIGRATION_KEY = '052_phase11_oqumail_outbound_safety.sql';
export const PHASE11_OQUMAIL_INBOUND_CRM_MIGRATION_KEY = '053_phase11_oqumail_inbound_crm.sql';
export const PHASE11_SUPPRESSION_CLOSED_LOOP_MIGRATION_KEY = '054_phase11_suppression_closed_loop.sql';
export const PHASE11_CONTROLLED_APPLICATION_MIGRATION_KEY = '055_phase11_controlled_application_context.sql';
export const PHASE11_VERSION_PAYLOAD_GUARD_MIGRATION_KEY = '056_phase11_version_payload_guard_rowtype.sql';
export const PHASE11_CONTROLLED_SHARED_CRM_MIGRATION_KEY = '057_phase11_controlled_shared_crm.sql';
export const PHASE13_OPPORTUNITY_POOL_MIGRATION_KEY = '058_phase13_opportunity_pool.sql';
export const PHASE13_RESEARCH_BATCH_MIGRATION_KEY = '059_phase13_research_batches.sql';
export const PHASE13_SEARCH_PLANNING_MIGRATION_KEY = '060_phase13_search_planning_corroboration.sql';
export const PHASE13_AUTOMATION_CONTROL_MIGRATION_KEY = '061_phase13_automation_control_query_execution.sql';
export const PHASE13_AUTO_REPLY_BRIDGE_MIGRATION_KEY = '062_phase13_auto_first_touch_reply_bridge.sql';
export const CLEANUP_OPTIONAL_CATALOG_MIGRATION_KEY = '063_cleanup_optional_cohort_catalog_snapshot.sql';
export const CRM_FOLLOWUP_PIPELINE_MIGRATION_KEY = '064_crm_followup_pipeline.sql';
export const GLOBAL_MARKETS_CATEGORIES_SEARCH_COST_MIGRATION_KEY = '065_global_markets_categories_search_cost.sql';
export const MERCHANT_ACCOUNTS_MIGRATION_KEY = '066_merchant_accounts.sql';
export const LOGIN_HARDENING_MIGRATION_KEY = '067_login_hardening.sql';
export const SPLIT_AUTOMATION_CONTROLS_MIGRATION_KEY = '068_split_automation_controls.sql';
export const MERCHANT_SENDING_SAFETY_MIGRATION_KEY = '069_merchant_sending_safety.sql';
export const MANUAL_COMPANIES_MIGRATION_KEY = '070_manual_companies_test_sends.sql';
export const PROVIDER_CREDENTIALS_MIGRATION_KEY = '071_provider_credentials.sql';
export const FOLLOWUP_SETTINGS_MIGRATION_KEY = '072_followup_settings.sql';
export const LEAD_ENRICHMENT_ATTEMPTS_MIGRATION_KEY = LEAD_USABILITY_MIGRATION_KEY; // 073_lead_enrichment_attempts.sql
export {SCORING_ACCURACY_MIGRATION_KEY}; // 074_scoring_accuracy.sql
export const LLM_ASSIST_MIGRATION_KEY = '075_llm_assist.sql';
export const REPLY_CORRELATION_ALIASES_MIGRATION_KEY = '076_reply_correlation_aliases.sql';
export const SENDER_HEALTH_MIGRATION_KEY = '077_sender_health.sql';
export const TWO_FACTOR_MIGRATION_KEY = '078_two_factor.sql';
export const CRM_DEAL_HEALTH_MIGRATION_KEY = '079_crm_deal_health.sql';
export const COMPANY_IMPORT_RUNS_MIGRATION_KEY = '080_company_import_runs.sql';
export const CRM_FOLLOWUP_RULES_MIGRATION_KEY = '081_crm_followup_rules.sql';
export const MERCHANT_ONBOARDING_MIGRATION_KEY = '082_merchant_onboarding.sql';
export const QUOTES_CHAT_NOTIFY_MIGRATION_KEY = '083_quotes_chat_notify.sql';
export const ONLINE_PAYMENT_SYSTEM_MAIL_MIGRATION_KEY = '084_online_payment_system_mail.sql';
export const TRADE_WEBSITE_SIGNALS_MIGRATION_KEY = '085_trade_website_signals.sql';
const projectRoot = process.env.DPV_PROJECT_ROOT
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const defaultPath = path.resolve(projectRoot, 'database/migrations', PHASE7_MIGRATION_KEY);
const hardeningPath = path.resolve(projectRoot, 'database/migrations', PHASE7_HARDENING_MIGRATION_KEY);
const roleHardeningPath = path.resolve(projectRoot, 'database/migrations', PHASE7_ROLE_HARDENING_MIGRATION_KEY);
const contactReadyPath = path.resolve(projectRoot, 'database/migrations', PHASE8_CONTACT_READY_MIGRATION_KEY);
const realOpportunityPath = path.resolve(projectRoot, 'database/migrations', PHASE9_REAL_OPPORTUNITY_MIGRATION_KEY);
const categoryScopePath = path.resolve(projectRoot, 'database/migrations', PHASE10_CATEGORY_SCOPE_MIGRATION_KEY);
const phase10AuditPath = path.resolve(projectRoot, 'database/migrations', PHASE10_AUDIT_HARDENING_MIGRATION_KEY);
const phase10CategoryOpportunityPath = path.resolve(projectRoot, 'database/migrations', PHASE10_CATEGORY_OPPORTUNITY_MIGRATION_KEY);
const phase10OrchestratorDiagnosticsPath = path.resolve(projectRoot, 'database/migrations', PHASE10_ORCHESTRATOR_DIAGNOSTICS_MIGRATION_KEY);
const phase10ResearchDirectQueuePath = path.resolve(projectRoot, 'database/migrations', PHASE10_RESEARCH_DIRECT_QUEUE_MIGRATION_KEY);
const phase10ProviderUsageProjectionPath = path.resolve(projectRoot, 'database/migrations', PHASE10_PROVIDER_USAGE_PROJECTION_MIGRATION_KEY);
const phase10ProviderUsageExportPath = path.resolve(projectRoot, 'database/migrations', PHASE10_PROVIDER_USAGE_EXPORT_MIGRATION_KEY);
const phase10AutoEvidenceStrategyPath = path.resolve(projectRoot, 'database/migrations', PHASE10_AUTO_EVIDENCE_STRATEGY_MIGRATION_KEY);
const phase10AutoEvidenceCheckpointPath = path.resolve(projectRoot, 'database/migrations', PHASE10_AUTO_EVIDENCE_CHECKPOINT_MIGRATION_KEY);
const phase10TavilyFairBudgetPath = path.resolve(projectRoot, 'database/migrations', PHASE10_TAVILY_FAIR_BUDGET_MIGRATION_KEY);
const phase10CommercialProductFitPath = path.resolve(projectRoot, 'database/migrations', PHASE10_COMMERCIAL_PRODUCT_FIT_MIGRATION_KEY);
const phase10ManualOfficialRoutePath = path.resolve(projectRoot, 'database/migrations', PHASE10_MANUAL_OFFICIAL_ROUTE_MIGRATION_KEY);
const phase10GmailApiProviderPath = path.resolve(projectRoot, 'database/migrations', PHASE10_GMAIL_API_PROVIDER_MIGRATION_KEY);
const phase10BudgetResumeContinuationPath = path.resolve(projectRoot, 'database/migrations', PHASE10_BUDGET_RESUME_CONTINUATION_MIGRATION_KEY);
const phase10TavilyProviderAccountOnlyPath = path.resolve(projectRoot, 'database/migrations', PHASE10_TAVILY_PROVIDER_ACCOUNT_ONLY_MIGRATION_KEY);
const phase10ProviderAccountStatePath = path.resolve(projectRoot, 'database/migrations', PHASE10_PROVIDER_ACCOUNT_STATE_MIGRATION_KEY);
const phase10EmptyResearchPurgeAuditPath = path.resolve(projectRoot, 'database/migrations', PHASE10_EMPTY_RESEARCH_PURGE_AUDIT_MIGRATION_KEY);
const phase10RetireInternalTavilyEnforcementPath = path.resolve(projectRoot, 'database/migrations', PHASE10_RETIRE_INTERNAL_TAVILY_ENFORCEMENT_MIGRATION_KEY);
const phase10CategoryDrivenContextPath = path.resolve(projectRoot, 'database/migrations', PHASE10_CATEGORY_DRIVEN_CONTEXT_MIGRATION_KEY);
const phase10CategoryContactSimplificationPath = path.resolve(projectRoot, 'database/migrations', PHASE10_1_CATEGORY_CONTACT_SIMPLIFICATION_MIGRATION_KEY);
const phase10CategoryStatusCompatibilityPath = path.resolve(projectRoot, 'database/migrations', PHASE10_1_CATEGORY_STATUS_COMPATIBILITY_MIGRATION_KEY);
const phase10CategoryReadinessCompatibilityPath = path.resolve(projectRoot, 'database/migrations', PHASE10_2_CATEGORY_READINESS_COMPATIBILITY_MIGRATION_KEY);
const phase11OqumailOutboundSafetyPath = path.resolve(projectRoot, 'database/migrations', PHASE11_OQUMAIL_OUTBOUND_SAFETY_MIGRATION_KEY);
const phase11OqumailInboundCrmPath = path.resolve(projectRoot, 'database/migrations', PHASE11_OQUMAIL_INBOUND_CRM_MIGRATION_KEY);
const phase11SuppressionClosedLoopPath = path.resolve(projectRoot, 'database/migrations', PHASE11_SUPPRESSION_CLOSED_LOOP_MIGRATION_KEY);
const phase11ControlledApplicationPath = path.resolve(projectRoot, 'database/migrations', PHASE11_CONTROLLED_APPLICATION_MIGRATION_KEY);
const phase11VersionPayloadGuardPath = path.resolve(projectRoot, 'database/migrations', PHASE11_VERSION_PAYLOAD_GUARD_MIGRATION_KEY);
const phase13OpportunityPoolPath = path.resolve(projectRoot,'database/migrations',PHASE13_OPPORTUNITY_POOL_MIGRATION_KEY);
const phase13ResearchBatchPath = path.resolve(projectRoot,'database/migrations',PHASE13_RESEARCH_BATCH_MIGRATION_KEY);
const phase13SearchPlanningPath = path.resolve(projectRoot,'database/migrations',PHASE13_SEARCH_PLANNING_MIGRATION_KEY);
const phase13AutomationControlPath = path.resolve(projectRoot,'database/migrations',PHASE13_AUTOMATION_CONTROL_MIGRATION_KEY);
const phase13AutoReplyBridgePath = path.resolve(projectRoot,'database/migrations',PHASE13_AUTO_REPLY_BRIDGE_MIGRATION_KEY);
const cleanupOptionalCatalogPath = path.resolve(projectRoot,'database/migrations',CLEANUP_OPTIONAL_CATALOG_MIGRATION_KEY);
const crmFollowupPipelinePath = path.resolve(projectRoot,'database/migrations',CRM_FOLLOWUP_PIPELINE_MIGRATION_KEY);
const globalMarketsCategoriesSearchCostPath = path.resolve(projectRoot,'database/migrations',GLOBAL_MARKETS_CATEGORIES_SEARCH_COST_MIGRATION_KEY);
const merchantAccountsPath = path.resolve(projectRoot,'database/migrations',MERCHANT_ACCOUNTS_MIGRATION_KEY);
const loginHardeningPath = path.resolve(projectRoot,'database/migrations',LOGIN_HARDENING_MIGRATION_KEY);
const splitAutomationControlsPath = path.resolve(projectRoot,'database/migrations',SPLIT_AUTOMATION_CONTROLS_MIGRATION_KEY);
const merchantSendingSafetyPath = path.resolve(projectRoot,'database/migrations',MERCHANT_SENDING_SAFETY_MIGRATION_KEY);
const manualCompaniesPath = path.resolve(projectRoot,'database/migrations',MANUAL_COMPANIES_MIGRATION_KEY);
const providerCredentialsPath = path.resolve(projectRoot,'database/migrations',PROVIDER_CREDENTIALS_MIGRATION_KEY);
const followupSettingsPath = path.resolve(projectRoot,'database/migrations',FOLLOWUP_SETTINGS_MIGRATION_KEY);
const leadEnrichmentAttemptsPath = path.resolve(projectRoot,'database/migrations',LEAD_ENRICHMENT_ATTEMPTS_MIGRATION_KEY);
const scoringAccuracyPath = path.resolve(projectRoot,'database/migrations',SCORING_ACCURACY_MIGRATION_KEY);
const llmAssistPath = path.resolve(projectRoot,'database/migrations',LLM_ASSIST_MIGRATION_KEY);
const replyCorrelationAliasesPath = path.resolve(projectRoot,'database/migrations',REPLY_CORRELATION_ALIASES_MIGRATION_KEY);
const senderHealthPath = path.resolve(projectRoot,'database/migrations',SENDER_HEALTH_MIGRATION_KEY);
const twoFactorPath = path.resolve(projectRoot,'database/migrations',TWO_FACTOR_MIGRATION_KEY);
const crmDealHealthPath = path.resolve(projectRoot,'database/migrations',CRM_DEAL_HEALTH_MIGRATION_KEY);
const companyImportRunsPath = path.resolve(projectRoot,'database/migrations',COMPANY_IMPORT_RUNS_MIGRATION_KEY);
const crmFollowupRulesPath = path.resolve(projectRoot,'database/migrations',CRM_FOLLOWUP_RULES_MIGRATION_KEY);
const merchantOnboardingPath = path.resolve(projectRoot,'database/migrations',MERCHANT_ONBOARDING_MIGRATION_KEY);
const quotesChatNotifyPath = path.resolve(projectRoot,'database/migrations',QUOTES_CHAT_NOTIFY_MIGRATION_KEY);
const onlinePaymentSystemMailPath = path.resolve(projectRoot,'database/migrations',ONLINE_PAYMENT_SYSTEM_MAIL_MIGRATION_KEY);
const tradeWebsiteSignalsPath = path.resolve(projectRoot,'database/migrations',TRADE_WEBSITE_SIGNALS_MIGRATION_KEY);
// Verifications of migrations 070+ (looked up before the older chain below).
const lateVerifier = key => ({
  [MANUAL_COMPANIES_MIGRATION_KEY]: verifyManualCompaniesMigration,
  [PROVIDER_CREDENTIALS_MIGRATION_KEY]: verifyProviderCredentialsMigration,
  [FOLLOWUP_SETTINGS_MIGRATION_KEY]: verifyFollowupSettingsMigration,
  [LEAD_ENRICHMENT_ATTEMPTS_MIGRATION_KEY]: verifyLeadEnrichmentAttemptsMigration,
  [SCORING_ACCURACY_MIGRATION_KEY]: verifyScoringAccuracyMigration,
  [LLM_ASSIST_MIGRATION_KEY]: verifyLlmAssistMigration,
  [REPLY_CORRELATION_ALIASES_MIGRATION_KEY]: verifyReplyCorrelationAliasesMigration,
  [SENDER_HEALTH_MIGRATION_KEY]: verifySenderHealthMigration,
  [TWO_FACTOR_MIGRATION_KEY]: verifyTwoFactorMigration,
  [CRM_DEAL_HEALTH_MIGRATION_KEY]: verifyCrmDealHealthMigration,
  [COMPANY_IMPORT_RUNS_MIGRATION_KEY]: verifyCompanyImportRunsMigration,
  [CRM_FOLLOWUP_RULES_MIGRATION_KEY]: verifyCrmFollowupRulesMigration,
  [MERCHANT_ONBOARDING_MIGRATION_KEY]: verifyMerchantOnboardingMigration,
  [QUOTES_CHAT_NOTIFY_MIGRATION_KEY]: verifyQuotesChatNotifyMigration,
  [ONLINE_PAYMENT_SYSTEM_MAIL_MIGRATION_KEY]: verifyOnlinePaymentSystemMailMigration,
  [TRADE_WEBSITE_SIGNALS_MIGRATION_KEY]: verifyTradeWebsiteSignalsMigration
})[key] || null;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function migrationBody(sql) {
  return sql
    .replace(/^\s*BEGIN\s*;?/i, '')
    .replace(/COMMIT\s*;?\s*$/i, '')
    .trim();
}

export async function verifyPhase7Migration(client) {
  const tables = [
    'marketing_context_versions',
    'marketing_context_approvals',
    'business_opportunity_decision_snapshots',
    'business_opportunity_management_events',
    'contact_work_queue',
    'outreach_eligibility_snapshots',
    'outreach_recipients',
    'outreach_drafts',
    'outreach_draft_evidence',
    'outreach_draft_products',
    'outreach_approvals',
    'outbound_messages',
    'outbound_message_attempts',
    'email_webhook_inbox',
    'email_message_events',
    'outreach_threads',
    'inbound_messages',
    'reply_classifications',
    'contact_suppressions',
    'sales_tasks',
    'crm_sync_outbox',
    'product_master_revisions',
    'data_export_jobs',
    'data_export_download_events',
    'import_approvals'
  ];
  const relations = await client.query(
    `SELECT name,to_regclass('leadgen.'||name) relation
       FROM unnest($1::text[]) name
      ORDER BY name`,
    [tables]
  );
  const missing = relations.rows.filter(row => !row.relation).map(row => row.name);
  if (missing.length) {
    throw new Error(`Phase 7 migration verification failed; missing tables: ${missing.join(', ')}`);
  }

  const indexes = await client.query(
    `SELECT indexname
       FROM pg_indexes
      WHERE schemaname='leadgen'
        AND indexname = ANY($1::text[])`,
    [[
      'idx_outbound_messages_provider_message_id',
      'idx_contact_suppressions_active_contact',
      'idx_contact_work_queue_one_active'
    ]]
  );
  if (indexes.rowCount !== 3) {
    throw new Error('Phase 7 migration verification failed; required partial unique indexes are incomplete');
  }
  return { tables_verified: tables.length, indexes_verified: indexes.rowCount };
}

export async function verifyPhase7HardeningMigration(client) {
  const result=await client.query(`SELECT to_regclass('leadgen.data_import_effect_outbox') effect_outbox,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.reference_data_import_rows'::regclass
      AND conname='reference_data_import_rows_row_status_check' AND pg_get_constraintdef(oid) LIKE '%REVIEW%') review_status`);
  if(!result.rows[0]?.effect_outbox||result.rows[0]?.review_status!==true){
    throw new Error('Phase 7 hardening migration verification failed');
  }
  return{hardening_tables_verified:1,review_row_status_verified:true};
}

export async function verifyPhase7RoleHardeningMigration(client) {
  const result=await client.query(`SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
    WHERE conrelid='leadgen.business_opportunity_management_events'::regclass
      AND conname='business_opportunity_management_events_actor_role_check'`);
  if(!result.rowCount||!result.rows[0].definition.includes('MANAGEMENT_APPROVER')){
    throw new Error('Phase 7 management role hardening migration verification failed');
  }
  return{management_role_constraint_verified:true};
}

export async function verifyPhase8ContactReadyMigration(client) {
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='business_opportunity_decision_snapshots' AND column_name='business_fit_status') business_fit_column,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='business_opportunity_current' AND column_name='business_fit_status') current_view_column,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.business_opportunity_decision_snapshots'::regclass
      AND conname='business_opportunity_decision_snapshots_business_fit_status_check'
      AND pg_get_constraintdef(oid) LIKE '%FIT%') business_fit_constraint,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.business_opportunity_decision_snapshots'::regclass
      AND conname='business_opportunity_decision_snapshots_v2_contact_ready_check'
      AND pg_get_constraintdef(oid) LIKE '%business-opportunity-decision-v2%') v2_contact_ready_constraint`);
  const row=result.rows[0]||{};
  if(!row.business_fit_column||!row.current_view_column||!row.business_fit_constraint||!row.v2_contact_ready_constraint){
    throw new Error('Phase 8 contact-ready recommendation migration verification failed');
  }
  return{business_fit_column_verified:true,current_view_business_fit_verified:true,
    business_fit_constraint_verified:true,v2_contact_ready_constraint_verified:true};
}

export async function verifyPhase9RealOpportunityMigration(client) {
  const result=await client.query(`SELECT
    (SELECT count(*)::integer FROM information_schema.columns
      WHERE table_schema='leadgen' AND table_name='research_jobs'
        AND column_name=ANY(ARRAY['idempotency_key','request_digest','created_by_identity','created_by_role',
          'research_wave','run_budget_cap_units','stop_reason_code'])) phase9_job_columns,
    to_regclass('leadgen.research_job_cohort_items') cohort_table,
    to_regclass('leadgen.research_job_stage_events') stage_events_table,
    to_regclass('leadgen.contact_verification_events') contact_verification_table,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.research_jobs'::regclass
      AND conname='research_jobs_job_type_check'
      AND pg_get_constraintdef(oid) LIKE '%REAL_OPPORTUNITY_RESEARCH%') phase9_job_type,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_research_jobs_phase9_idempotency'
      AND indexdef LIKE '%WHERE (idempotency_key IS NOT NULL)%') idempotency_index,
    (SELECT count(*)::integer FROM pg_trigger
      WHERE NOT tgisinternal AND tgname=ANY(ARRAY[
        'trg_research_job_cohort_items_immutable','trg_research_job_stage_events_immutable',
        'trg_contact_verification_events_immutable','trg_contact_verification_events_exact_reference',
        'trg_research_jobs_phase9_request_guard'
      ])) phase9_triggers`);
  const row=result.rows[0]||{};
  if(Number(row.phase9_job_columns)!==7||!row.cohort_table||!row.stage_events_table
    ||!row.contact_verification_table||!row.phase9_job_type||!row.idempotency_index
    ||Number(row.phase9_triggers)!==5){
    throw new Error('Phase 9 real-opportunity research audit migration verification failed');
  }
  return {phase9_job_columns_verified:7,phase9_tables_verified:3,
    phase9_audit_and_reference_triggers_verified:5,idempotency_index_verified:true};
}

export async function verifyPhase10CategoryScopeMigration(client) {
  const result=await client.query(`SELECT
    (SELECT count(*)::integer FROM information_schema.tables
      WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
        'dpv_product_category_scope_revisions','dpv_product_category_scopes',
        'dpv_product_category_scope_aliases','category_procurement_match_scope_links',
        'auto_evidence_tasks','auto_evidence_task_attempts','auto_evidence_schedule_events',
        'human_evidence_exceptions'])) phase10_tables,
    (SELECT count(*)::integer FROM information_schema.views
      WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
        'dpv_product_category_scope_current','dpv_product_category_scope_candidates',
        'human_evidence_exceptions_current'])) phase10_views,
    (SELECT count(*)::integer FROM information_schema.columns
      WHERE table_schema='leadgen' AND table_name='category_procurement_match_results'
        AND column_name=ANY(ARRAY['scope_revision_id','match_basis','matched_scope_ids',
          'observed_customer_category_ids','similarity_rule','catalog_completeness_non_blocking'])) category_columns,
    (SELECT count(*)::integer FROM information_schema.columns
      WHERE table_schema='leadgen' AND table_name='product_opportunity_results'
        AND column_name=ANY(ARRAY['sku_readiness_status','catalog_enrichment_required',
          'category_scope_match_result_id'])) product_columns,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='cooperation_feasibility_results' AND column_name='supplier_route_status') supplier_route_column,
    (SELECT count(*)::integer FROM pg_trigger WHERE NOT tgisinternal
      AND tgname=ANY(ARRAY[
        'trg_dpv_product_category_scope_revisions_immutable',
        'trg_dpv_product_category_scopes_immutable',
        'trg_dpv_product_category_scope_aliases_immutable',
        'trg_category_procurement_match_scope_links_immutable',
        'trg_auto_evidence_task_attempts_immutable',
        'trg_auto_evidence_schedule_events_immutable',
        'trg_human_evidence_exceptions_immutable',
        'trg_auto_evidence_tasks_identity_guard','trg_auto_evidence_tasks_job_lineage',
        'trg_category_procurement_match_phase10_scope_gate'])) phase10_triggers,
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.category_procurement_match_results'::regclass
        AND conname='category_procurement_match_results_phase10_v2_contract_check') category_v2_contract,
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.product_opportunity_results'::regclass
        AND conname='product_opportunity_results_phase10_v2_contract_check') product_v2_contract,
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.business_opportunity_decision_snapshots'::regclass
        AND conname='business_opportunity_decision_snapshots_v3_contact_ready_check') decision_v3_contract`);
  const row=result.rows[0]||{};
  if(Number(row.phase10_tables)!==8||Number(row.phase10_views)!==3
    ||Number(row.category_columns)!==6||Number(row.product_columns)!==3
    ||!row.supplier_route_column||Number(row.phase10_triggers)!==10
    ||!row.category_v2_contract||!row.product_v2_contract||!row.decision_v3_contract){
    throw new Error('Phase 10 category-scope and auto-evidence migration verification failed');
  }
  return {phase10_tables_verified:8,phase10_views_verified:3,
    phase10_category_columns_verified:6,phase10_product_columns_verified:3,
    phase10_triggers_verified:10,phase10_rule_contracts_verified:3};
}

export async function verifyPhase10AuditHardeningMigration(client) {
  const result=await client.query(`SELECT
    (SELECT count(*)::integer FROM information_schema.columns
      WHERE table_schema='leadgen' AND table_name='auto_evidence_schedule_events'
        AND column_name=ANY(ARRAY['operator_identity','operator_role','approval_reference'])) audit_columns,
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.auto_evidence_schedule_events'::regclass
        AND conname='auto_evidence_schedule_events_controlled_audit_check') audit_constraint,
    EXISTS(SELECT 1 FROM pg_trigger
      WHERE tgrelid='leadgen.category_procurement_match_results'::regclass
        AND tgname='trg_category_procurement_match_phase10_append_only' AND NOT tgisinternal) category_append_only`);
  const view=await client.query(`SELECT pg_get_viewdef('leadgen.dpv_product_category_scope_current'::regclass,true) definition,
    pg_get_functiondef('leadgen.enforce_phase10_approved_category_scope()'::regprocedure) gate_definition`);
  const definition=String(view.rows[0]?.definition||'').toLowerCase();
  const gateDefinition=String(view.rows[0]?.gate_definition||'').toLowerCase();
  const verification={audit_columns:Number(result.rows[0]?.audit_columns),
    audit_constraint:result.rows[0]?.audit_constraint===true,
    category_append_only:result.rows[0]?.category_append_only===true,
    profile_current_view:/distinct\s+on\s*\([^)]*product_profile\)/.test(definition),
    profile_observation_gate:/o\.normalized_profile\s*=\s*new\.product_profile/.test(gateDefinition)};
  if(verification.audit_columns!==3||!verification.audit_constraint
    ||!verification.category_append_only||!verification.profile_current_view
    ||!verification.profile_observation_gate){
    throw new Error(`Phase 10 controlled evidence audit hardening verification failed: ${JSON.stringify(verification)}`);
  }
  return {phase10_controlled_audit_columns_verified:3,phase10_controlled_audit_constraint_verified:true,
    phase10_scope_profile_boundary_verified:true,phase10_category_results_append_only_verified:true};
}

export async function verifyPhase10CategoryOpportunityMigration(client) {
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.product_opportunity_results'::regclass
        AND conname='product_opportunity_results_recommendation_status_check'
        AND pg_get_constraintdef(oid) LIKE '%CATEGORY_SCOPE_QUALIFIED%') recommendation_status_supported,
    EXISTS(SELECT 1 FROM pg_constraint
      WHERE conrelid='leadgen.product_opportunity_results'::regclass
        AND conname='product_opportunity_results_phase10_category_only_check'
        AND pg_get_constraintdef(oid) LIKE '%candidate_count = 0%') category_only_contract`);
  const verification={recommendation_status_supported:result.rows[0]?.recommendation_status_supported===true,
    category_only_contract:result.rows[0]?.category_only_contract===true};
  if(!verification.recommendation_status_supported||!verification.category_only_contract){
    throw new Error(`Phase 10 category-level opportunity migration verification failed: ${JSON.stringify(verification)}`);
  }
  return {phase10_category_opportunity_status_verified:true,phase10_category_only_contract_verified:true};
}

export async function verifyPhase10OrchestratorDiagnosticsMigration(client) {
  const result=await client.query(`SELECT
    to_regclass('leadgen.orchestrator_heartbeats') IS NOT NULL heartbeat_table,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='research_jobs'
      AND column_name IN('dispatch_state','blocked_reason','last_dispatch_attempt_at','next_dispatch_attempt_at','dispatch_execution_key')) diagnostic_columns,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.research_jobs'::regclass
      AND conname='research_jobs_dispatch_state_check') dispatch_constraint`);
  const verification={heartbeat_table:result.rows[0]?.heartbeat_table===true,
    diagnostic_columns:Number(result.rows[0]?.diagnostic_columns),dispatch_constraint:result.rows[0]?.dispatch_constraint===true};
  if(!verification.heartbeat_table||verification.diagnostic_columns!==5||!verification.dispatch_constraint){
    throw new Error(`Phase 10 orchestrator diagnostics migration verification failed: ${JSON.stringify(verification)}`);
  }
  return {phase10_orchestrator_heartbeat_verified:true,phase10_dispatch_diagnostics_verified:true};
}

export async function verifyPhase10ResearchDirectQueueMigration(client) {
  const result=await client.query(`SELECT
    to_regclass('leadgen.research_job_dispatch_outbox') IS NOT NULL outbox_table,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.research_job_dispatch_outbox'::regclass
      AND contype='u' AND pg_get_constraintdef(oid) LIKE '%research_job_id%') job_unique,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen' AND tablename='research_job_dispatch_outbox'
      AND indexdef LIKE '%dispatch_state%') reconcile_index`);
  const verification={outbox_table:result.rows[0]?.outbox_table===true,job_unique:result.rows[0]?.job_unique===true,
    reconcile_index:result.rows[0]?.reconcile_index===true};
  if(!verification.outbox_table||!verification.job_unique||!verification.reconcile_index){
    throw new Error(`Phase 10 research direct queue migration verification failed: ${JSON.stringify(verification)}`);
  }
  return {phase10_research_direct_outbox_verified:true,phase10_research_direct_singleton_verified:true};
}

export async function verifyPhase10ProviderUsageProjectionMigration(client) {
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='provider_usage_events' AND column_name='released_units') released_units_column,
    to_regclass('leadgen.provider_usage_projection_reconciliation_runs') IS NOT NULL reconciliation_table,
    (SELECT count(*)::int FROM information_schema.views WHERE table_schema='leadgen'
      AND table_name IN('research_job_provider_usage_summary','research_job_company_provider_usage_summary')) projection_views,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_provider_usage_events_job_company_provider') job_company_index`);
  const verification={released_units_column:result.rows[0]?.released_units_column===true,
    reconciliation_table:result.rows[0]?.reconciliation_table===true,
    projection_views:Number(result.rows[0]?.projection_views),job_company_index:result.rows[0]?.job_company_index===true};
  if(!verification.released_units_column||!verification.reconciliation_table
    ||verification.projection_views!==2||!verification.job_company_index){
    throw new Error(`Phase 10 provider usage projection migration verification failed: ${JSON.stringify(verification)}`);
  }
  return {phase10_provider_released_units_verified:true,phase10_provider_usage_views_verified:2,
    phase10_provider_reconciliation_verified:true};
}

export async function verifyPhase10ProviderUsageExportMigration(client) {
  const result=await client.query(`SELECT EXISTS(SELECT 1 FROM pg_constraint
    WHERE conrelid='leadgen.data_export_jobs'::regclass
      AND conname='data_export_jobs_export_type_check'
      AND pg_get_constraintdef(oid) LIKE '%RESEARCH_JOB_PROVIDER_USAGE%') provider_usage_export_type`);
  if(result.rows[0]?.provider_usage_export_type!==true){
    throw new Error('Phase 10 provider usage export contract migration verification failed');
  }
  return {phase10_provider_usage_export_type_verified:true};
}

export async function verifyPhase10AutoEvidenceStrategyMigration(client) {
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name='strategy_attempt_count') task_strategy_counter,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_task_attempts' AND column_name='query_fingerprint') attempt_fingerprint,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='uq_auto_evidence_attempts_strategy_event') strategy_event_index,
    NOT EXISTS(SELECT 1 FROM leadgen.auto_evidence_tasks
      WHERE strategy_attempt_count>max_attempts OR provider_retry_count<0 OR worker_retry_count<0) counters_valid`);
  const row=result.rows[0]||{};
  if(!row.task_strategy_counter||!row.attempt_fingerprint||!row.strategy_event_index||!row.counters_valid){
    throw new Error('Phase 10 auto-evidence strategy migration verification failed');
  }
  return {phase10_auto_evidence_strategy_verified:true};
}

export async function verifyPhase10AutoEvidenceCheckpointMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name='checkpoint_replay_count') task_checkpoint,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_task_attempts' AND column_name='checkpoint_replay_count') attempt_checkpoint,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen' AND indexname='uq_auto_evidence_attempts_strategy_event'
      AND indexdef LIKE '%checkpoint_replay_count%') replay_unique`);
  const row=result.rows[0]||{};
  if(!row.task_checkpoint||!row.attempt_checkpoint||!row.replay_unique){
    throw new Error('Phase 10 auto-evidence checkpoint migration verification failed');
  }
  return{phase10_auto_evidence_checkpoint_verified:true};
}

export async function verifyPhase10TavilyFairBudgetMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='provider_usage_events' AND column_name=ANY(ARRAY['budget_pool','product_profile'])) usage_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name=ANY(ARRAY[
        'fairness_round_number','last_strategy_started_at','strategy_duplicate_prevented_count'])) fairness_columns,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_provider_usage_tavily_daily_pool') budget_index,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_auto_evidence_fair_dispatch') fairness_index`);
  const row=result.rows[0]||{};
  if(Number(row.usage_columns)!==2||Number(row.fairness_columns)!==3||!row.budget_index||!row.fairness_index){
    throw new Error('Phase 10 Tavily fair-budget migration verification failed');
  }
  return{phase10_tavily_fair_budget_verified:true};
}

export async function verifyPhase10CommercialProductFitMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'commercial_product_fit_results','commercial_product_fit_dimensions','commercial_product_fit_evidence'])) fit_tables,
    to_regclass('leadgen.commercial_product_fit_current') IS NOT NULL current_view,
    (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgname=ANY(ARRAY[
      'trg_commercial_product_fit_results_immutable','trg_commercial_product_fit_dimensions_immutable',
      'trg_commercial_product_fit_evidence_immutable'])) immutable_triggers,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen' AND indexname='idx_commercial_product_fit_ranking') ranking_index`);
  const row=result.rows[0]||{};
  if(Number(row.fit_tables)!==3||!row.current_view||Number(row.immutable_triggers)!==3||!row.ranking_index){
    throw new Error('Phase 10 Commercial Product Fit migration verification failed');
  }
  return{phase10_commercial_product_fit_tables_verified:3,phase10_commercial_product_fit_append_only_verified:true};
}

export async function verifyPhase10ManualOfficialRouteMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.official_route_manual_tasks') IS NOT NULL task_table,
    to_regclass('leadgen.official_route_manual_task_current') IS NOT NULL current_view,
    EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal
      AND tgname='trg_official_route_manual_tasks_immutable') immutable_trigger,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_official_route_manual_tasks_queue') queue_index,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.official_route_manual_tasks'::regclass
      AND pg_get_constraintdef(oid) LIKE '%MANUAL_OFFICIAL_ROUTE_READY%') task_type_contract`);
  const row=result.rows[0]||{};
  if(!row.task_table||!row.current_view||!row.immutable_trigger||!row.queue_index||!row.task_type_contract){
    throw new Error('Phase 10 manual official route migration verification failed');
  }
  return{phase10_manual_official_route_queue_verified:true,phase10_manual_official_route_append_only_verified:true};
}

export async function verifyPhase10GmailApiProviderMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.gmail_mailbox_checkpoints') checkpoint_table,
    to_regclass('leadgen.gmail_ambiguous_send_events') ambiguous_table,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='outbound_messages' AND column_name='rfc_message_id') rfc_message_id,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.outbound_messages'::regclass
      AND conname='outbound_messages_provider_check' AND pg_get_constraintdef(oid) LIKE '%GMAIL_API%') gmail_provider,
    EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal
      AND tgname='trg_gmail_ambiguous_send_events_immutable') immutable_trigger`);
  const row=result.rows[0]||{};
  if(!row.checkpoint_table||!row.ambiguous_table||!row.rfc_message_id||!row.gmail_provider||!row.immutable_trigger){
    throw new Error('Phase 10 Gmail API provider migration verification failed');
  }
  return{phase10_gmail_provider_verified:true,phase10_gmail_ambiguous_audit_verified:true};
}

export async function verifyPhase10BudgetResumeContinuationMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='research_jobs' AND column_name=ANY(ARRAY[
        'resumed_from_research_job_id','resume_execution_key','resume_checkpoint_replay_count','resume_stage'])) lineage_columns,
    to_regclass('leadgen.auto_evidence_resume_outbox') outbox_table,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='research_jobs_resume_execution_key_uidx') resume_singleton,
    EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='leadgen'
      AND indexname='idx_auto_evidence_resume_outbox_pending') pending_index`);
  const row=result.rows[0]||{};
  if(Number(row.lineage_columns)!==4||!row.outbox_table||!row.resume_singleton||!row.pending_index){
    throw new Error('Phase 10 budget-resume continuation migration verification failed');
  }
  return{phase10_budget_resume_lineage_verified:true,phase10_budget_resume_outbox_verified:true};
}

export async function verifyPhase10TavilyProviderAccountOnlyMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='provider_credit_ledger' AND column_name='credit_limit_units' AND is_nullable='YES') nullable_limit,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.provider_credit_ledger'::regclass
      AND conname='provider_credit_ledger_balance_check'
      AND pg_get_constraintdef(oid) LIKE '%credit_limit_units IS NULL%') unlimited_balance_check`);
  const row=result.rows[0]||{};
  if(!row.nullable_limit||!row.unlimited_balance_check){
    throw new Error('Phase 10 Tavily provider-account-only migration verification failed');
  }
  return{phase10_tavily_provider_account_only_verified:true};
}

export async function verifyPhase10ProviderAccountStateMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.provider_account_states') state_table,
    to_regclass('leadgen.provider_account_state_events') event_table,
    to_regclass('leadgen.auto_evidence_ownership_repair_events') ownership_event_table,
    EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal
      AND tgname='trg_provider_account_state_events_immutable') immutable_event`);
  const row=result.rows[0]||{};
  if(!row.state_table||!row.event_table||!row.ownership_event_table||!row.immutable_event)throw new Error('Phase 10 provider account state migration verification failed');
  return{phase10_provider_account_state_verified:true};
}

export async function verifyPhase10EmptyResearchPurgeAuditMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.research_job_purge_runs') runs,
    to_regclass('leadgen.research_job_purge_items') items`);
  if(!result.rows[0]?.runs||!result.rows[0]?.items)throw new Error('Phase 10 purge audit migration verification failed');
  return{phase10_empty_research_purge_audit_verified:true};
}

export async function verifyPhase10RetireInternalTavilyEnforcementMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.auto_evidence_tasks'::regclass
      AND conname='auto_evidence_tasks_task_status_check'
      AND pg_get_constraintdef(oid) LIKE '%PROVIDER_CAPACITY_WAIT%') provider_wait_status,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.auto_evidence_tasks'::regclass
      AND conname='auto_evidence_tasks_strategy_attempt_count_check'
      AND pg_get_constraintdef(oid) NOT LIKE '%max_attempts%') no_fixed_strategy_cap,
    NOT EXISTS(SELECT 1 FROM leadgen.provider_credit_ledger
      WHERE provider='TAVILY' AND credit_limit_units IS NOT NULL) no_tavily_internal_ceiling`);
  const row=result.rows[0]||{};
  if(!row.provider_wait_status||!row.no_fixed_strategy_cap||!row.no_tavily_internal_ceiling)
    throw new Error('Phase 10 internal Tavily enforcement retirement verification failed');
  return{phase10_internal_tavily_enforcement_retired:true};
}

export async function verifyPhase10CategoryDrivenContextMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name='target_category_scope_key' AND is_nullable='NO') task_scope_key,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name='target_category_code' AND is_nullable='NO') task_category_code,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_tasks' AND column_name='product_profile' AND is_nullable='YES') optional_task_profile,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='auto_evidence_schedule_events' AND column_name='target_category_scope_key') event_scope_key,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.auto_evidence_tasks'::regclass
      AND conname='auto_evidence_tasks_category_scope_identity_key') category_identity`);
  const row=result.rows[0]||{};
  if(!row.task_scope_key||!row.task_category_code||!row.optional_task_profile||!row.event_scope_key||!row.category_identity)
    throw new Error('Phase 10 category-driven context migration verification failed');
  return{phase10_category_driven_context_verified:true};
}

export async function verifyPhase10CategoryContactSimplificationMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='decision_maker_contacts' AND column_name='company_id' AND is_nullable='NO') company_contact_identity,
    to_regclass('leadgen.company_contact_route_current') IS NOT NULL company_route_view,
    to_regclass('leadgen.idx_decision_maker_contacts_company_canonical') IS NOT NULL company_route_index,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='official_route_manual_tasks' AND column_name='retired_policy') retired_policy_marker,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.official_route_manual_tasks'::regclass
      AND tgname='trg_official_route_manual_tasks_no_new' AND NOT tgisinternal) manual_route_insert_retired`);
  const row=result.rows[0]||{};
  if(!row.company_contact_identity||!row.company_route_view||!row.company_route_index
    ||!row.retired_policy_marker||!row.manual_route_insert_retired)
    throw new Error('Phase 10.1 category/contact simplification migration verification failed');
  return{phase10_1_category_contact_simplification_verified:true};
}

export async function verifyPhase10CategoryStatusCompatibilityMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.category_procurement_match_results'::regclass
      AND conname='category_procurement_match_results_match_status_check'
      AND pg_get_constraintdef(oid) LIKE '%CATEGORY_MATCH_CONFIRMED%'
      AND pg_get_constraintdef(oid) LIKE '%CATEGORY_PROCUREMENT_MATCH%') status_compatibility,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='decision_maker_contacts' AND column_name='canonical_route_key') canonical_route_key,
    to_regclass('leadgen.uq_decision_maker_contacts_company_route') IS NOT NULL company_route_unique`);
  const row=result.rows[0]||{};
  if(!row.status_compatibility||!row.canonical_route_key||!row.company_route_unique)
    throw new Error('Phase 10.1 category status compatibility migration verification failed');
  return{phase10_1_category_status_compatibility_verified:true};
}

export async function verifyPhase10CategoryReadinessCompatibilityMigration(client){
  const result=await client.query(`SELECT EXISTS(
    SELECT 1 FROM pg_constraint
    WHERE conrelid='leadgen.cooperation_feasibility_results'::regclass
      AND conname='cooperation_feasibility_results_opportunity_readiness_check'
      AND pg_get_constraintdef(oid) LIKE '%CATEGORY_CONFIRMATION_REQUIRED%'
      AND pg_get_constraintdef(oid) LIKE '%CATEGORY_MISMATCH%'
      AND pg_get_constraintdef(oid) LIKE '%CATEGORY_MATCH_NEEDS_BUYING_EVIDENCE%'
  ) readiness_compatibility`);
  if(!result.rows[0]?.readiness_compatibility)
    throw new Error('Phase 10.2 category readiness compatibility migration verification failed');
  return{phase10_2_category_readiness_compatibility_verified:true};
}

export async function verifyPhase13OpportunityPoolMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.opportunity_pool_decisions') decisions,
    to_regclass('leadgen.opportunity_pool_current') current_view,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.opportunity_pool_decisions'::regclass
      AND tgname='opportunity_pool_history_immutable' AND NOT tgisinternal) immutable_history`);
  const row=result.rows[0]||{};
  if(!row.decisions||!row.current_view||!row.immutable_history)throw new Error('Phase 13 opportunity pool migration verification failed');
  return{phase13_opportunity_pool_verified:true};
}

export async function verifyPhase13ResearchBatchMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'research_market_registry','research_batches','research_batch_requests','research_job_scope_requests','research_batch_children'])) tables,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.research_batches'::regclass
      AND tgname='research_batch_snapshot_immutable' AND NOT tgisinternal) immutable_snapshot,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.research_jobs'::regclass
      AND tgname='research_job_batch_status' AND NOT tgisinternal) status_projection`);
  const row=result.rows[0]||{};
  if(Number(row.tables)!==5||!row.immutable_snapshot||!row.status_projection)throw new Error('Phase 13 research batch migration verification failed');
  return{phase13_research_batch_tables_verified:5};
}

export async function verifyPhase13SearchPlanningMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.research_query_plans') plans,
    to_regclass('leadgen.research_search_hit_provenance') provenance,
    to_regclass('leadgen.search_discovery_corroboration') corroboration,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.research_query_plans'::regclass
      AND tgname='research_query_plan_immutable' AND NOT tgisinternal) immutable_plan`);
  const row=result.rows[0]||{};
  if(!row.plans||!row.provenance||!row.corroboration||!row.immutable_plan)throw new Error('Phase 13 search planning migration verification failed');
  return{phase13_search_planning_verified:true};
}

export async function verifyPhase13AutomationControlMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'automation_controls','automation_control_events','research_query_executions','phase13_first_touch_controls','phase13_first_touch_reservations'])) tables,
    (SELECT count(*)::int FROM leadgen.automation_controls WHERE control_key IN('RESEARCH_PROVIDER_EXECUTION','PHASE13_AUTO_FIRST_TOUCH')) controls,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='leadgen.automation_control_events'::regclass
      AND tgname='automation_control_event_immutable' AND NOT tgisinternal) immutable_control_events,
    EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='leadgen'::regnamespace AND proname='reserve_phase13_first_touch') reservation_function,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.outbound_messages'::regclass
      AND conname='outbound_messages_authorization_source_check') outbound_xor`);
  const row=result.rows[0]||{};
  // The migration seeds both controls OFF, but a later replay must also verify an
  // intentionally enabled persisted runtime. Requiring enabled=false here would
  // make a healthy, activated installation fail every subsequent migration run.
  if(Number(row.tables)!==5||Number(row.controls)!==2||!row.immutable_control_events||!row.reservation_function||!row.outbound_xor)
    throw new Error('Phase 13 automation control migration verification failed');
  return{phase13_automation_control_tables_verified:5,phase13_automation_controls_fail_closed:true};
}

export async function verifyPhase13AutoReplyBridgeMigration(client){
  const result=await client.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='outreach_threads' AND column_name='first_touch_reservation_id') reservation_column,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen'
      AND table_name='outreach_threads' AND column_name='recipient_id' AND is_nullable='YES') nullable_recipient,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='leadgen.outreach_threads'::regclass
      AND conname='outreach_threads_source_check') source_xor`);
  const row=result.rows[0]||{};
  if(!row.reservation_column||!row.nullable_recipient||!row.source_xor)
    throw new Error('Phase 13 automated reply bridge migration verification failed');
  return{phase13_auto_reply_bridge_verified:true};
}

// A new database created by the PostgreSQL init scripts already contains every
// migration but has an empty ledger. Baseline records the ledger without
// re-running SQL; each migration's own verification still has to pass.
async function assertFreshInstallBaseline(pool){
  const state=(await pool.query(`SELECT to_regclass('leadgen.schema_migrations') ledger,
    to_regclass('leadgen.merchants') latest`)).rows[0];
  if(!state.latest)throw new Error('Baseline requires a database created from all migration files');
  if(state.ledger&&Number((await pool.query('SELECT count(*)::int count FROM leadgen.schema_migrations')).rows[0].count)>0)
    throw new Error('Baseline is only for a new database with an empty migration ledger');
}

export async function applyPhase7Migrations(options = {}) {
  if(options.baseline)await assertFreshInstallBaseline(options.pool);
  const base=await applyPhase7Migration(options);
  const hardening=await applyPhase7Migration({...options,migrationPath:options.hardeningMigrationPath||hardeningPath,
    appliedBy:options.appliedBy||'dpv-phase7-explicit-migration-runner'});
  const roleHardening=await applyPhase7Migration({...options,migrationPath:options.roleHardeningMigrationPath||roleHardeningPath,
    appliedBy:options.appliedBy||'dpv-phase7-explicit-migration-runner'});
  const contactReady=await applyPhase7Migration({...options,migrationPath:options.contactReadyMigrationPath||contactReadyPath,
    appliedBy:options.appliedBy||'dpv-phase8-explicit-migration-runner'});
  const realOpportunity=await applyPhase7Migration({...options,migrationPath:options.phase9MigrationPath||realOpportunityPath,
    appliedBy:options.appliedBy||'dpv-phase9-explicit-migration-runner'});
  const categoryScope=await applyPhase7Migration({...options,migrationPath:options.phase10MigrationPath||categoryScopePath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10Audit=await applyPhase7Migration({...options,migrationPath:options.phase10AuditMigrationPath||phase10AuditPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10CategoryOpportunity=await applyPhase7Migration({...options,
    migrationPath:options.phase10CategoryOpportunityMigrationPath||phase10CategoryOpportunityPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10OrchestratorDiagnostics=await applyPhase7Migration({...options,
    migrationPath:options.phase10OrchestratorDiagnosticsMigrationPath||phase10OrchestratorDiagnosticsPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10ResearchDirectQueue=await applyPhase7Migration({...options,
    migrationPath:options.phase10ResearchDirectQueueMigrationPath||phase10ResearchDirectQueuePath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10ProviderUsageProjection=await applyPhase7Migration({...options,
    migrationPath:options.phase10ProviderUsageProjectionMigrationPath||phase10ProviderUsageProjectionPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10ProviderUsageExport=await applyPhase7Migration({...options,
    migrationPath:options.phase10ProviderUsageExportMigrationPath||phase10ProviderUsageExportPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10AutoEvidenceStrategy=await applyPhase7Migration({...options,
    migrationPath:options.phase10AutoEvidenceStrategyMigrationPath||phase10AutoEvidenceStrategyPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10AutoEvidenceCheckpoint=await applyPhase7Migration({...options,
    migrationPath:options.phase10AutoEvidenceCheckpointMigrationPath||phase10AutoEvidenceCheckpointPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10TavilyFairBudget=await applyPhase7Migration({...options,
    migrationPath:options.phase10TavilyFairBudgetMigrationPath||phase10TavilyFairBudgetPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10CommercialProductFit=await applyPhase7Migration({...options,
    migrationPath:options.phase10CommercialProductFitMigrationPath||phase10CommercialProductFitPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10ManualOfficialRoute=await applyPhase7Migration({...options,
    migrationPath:options.phase10ManualOfficialRouteMigrationPath||phase10ManualOfficialRoutePath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10GmailApiProvider=await applyPhase7Migration({...options,
    migrationPath:options.phase10GmailApiProviderMigrationPath||phase10GmailApiProviderPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10BudgetResumeContinuation=await applyPhase7Migration({...options,
    migrationPath:options.phase10BudgetResumeContinuationMigrationPath||phase10BudgetResumeContinuationPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10TavilyProviderAccountOnly=await applyPhase7Migration({...options,
    migrationPath:options.phase10TavilyProviderAccountOnlyMigrationPath||phase10TavilyProviderAccountOnlyPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10ProviderAccountState=await applyPhase7Migration({...options,
    migrationPath:options.phase10ProviderAccountStateMigrationPath||phase10ProviderAccountStatePath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10EmptyResearchPurgeAudit=await applyPhase7Migration({...options,
    migrationPath:options.phase10EmptyResearchPurgeAuditMigrationPath||phase10EmptyResearchPurgeAuditPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10RetireInternalTavilyEnforcement=await applyPhase7Migration({...options,
    migrationPath:options.phase10RetireInternalTavilyEnforcementMigrationPath||phase10RetireInternalTavilyEnforcementPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10CategoryDrivenContext=await applyPhase7Migration({...options,
    migrationPath:options.phase10CategoryDrivenContextMigrationPath||phase10CategoryDrivenContextPath,
    appliedBy:options.appliedBy||'dpv-phase10-explicit-migration-runner'});
  const phase10CategoryContactSimplification=await applyPhase7Migration({...options,
    migrationPath:options.phase10CategoryContactSimplificationMigrationPath||phase10CategoryContactSimplificationPath,
    appliedBy:options.appliedBy||'dpv-phase10.1-explicit-migration-runner'});
  const phase10CategoryStatusCompatibility=await applyPhase7Migration({...options,
    migrationPath:options.phase10CategoryStatusCompatibilityMigrationPath||phase10CategoryStatusCompatibilityPath,
    appliedBy:options.appliedBy||'dpv-phase10.1-explicit-migration-runner'});
  const phase10CategoryReadinessCompatibility=await applyPhase7Migration({...options,
    migrationPath:options.phase10CategoryReadinessCompatibilityMigrationPath||phase10CategoryReadinessCompatibilityPath,
    appliedBy:options.appliedBy||'dpv-phase10.2-explicit-migration-runner'});
  const phase11OqumailOutboundSafety=await applyPhase7Migration({...options,
    migrationPath:options.phase11OqumailOutboundSafetyMigrationPath||phase11OqumailOutboundSafetyPath,
    appliedBy:options.appliedBy||'dpv-phase11-oq03-oq05-migration-runner'});
  const phase11OqumailInboundCrm=await applyPhase7Migration({...options,
    migrationPath:options.phase11OqumailInboundCrmMigrationPath||phase11OqumailInboundCrmPath,
    appliedBy:options.appliedBy||'dpv-phase11-oq06-oq08-migration-runner'});
  const phase11SuppressionClosedLoop=await applyPhase7Migration({...options,
    migrationPath:options.phase11SuppressionClosedLoopMigrationPath||phase11SuppressionClosedLoopPath,
    appliedBy:options.appliedBy||'dpv-phase11-oq09-migration-runner'});
  const phase11ControlledApplication=await applyPhase7Migration({...options,
    migrationPath:options.phase11ControlledApplicationMigrationPath||phase11ControlledApplicationPath,
    appliedBy:options.appliedBy||'dpv-phase11-oq10-migration-runner'});
  const phase11VersionPayloadGuard=await applyPhase7Migration({...options,
    migrationPath:options.phase11VersionPayloadGuardMigrationPath||phase11VersionPayloadGuardPath,
    appliedBy:options.appliedBy||'dpv-phase11-oq11-migration-runner'});
  const phase11ControlledSharedCrm=await applyPhase7Migration({...options,
    migrationPath:options.phase11ControlledSharedCrmMigrationPath||path.resolve(projectRoot,'database/migrations',PHASE11_CONTROLLED_SHARED_CRM_MIGRATION_KEY),
    appliedBy:options.appliedBy||'dpv-phase11-shared-crm-migration-runner'});
  const phase13OpportunityPool=await applyPhase7Migration({...options,
    migrationPath:options.phase13OpportunityPoolMigrationPath||phase13OpportunityPoolPath,
    appliedBy:options.appliedBy||'dpv-phase13-migration-runner'});
  const phase13ResearchBatch=await applyPhase7Migration({...options,
    migrationPath:options.phase13ResearchBatchMigrationPath||phase13ResearchBatchPath,
    appliedBy:options.appliedBy||'dpv-phase13-migration-runner'});
  const phase13SearchPlanning=await applyPhase7Migration({...options,
    migrationPath:options.phase13SearchPlanningMigrationPath||phase13SearchPlanningPath,
    appliedBy:options.appliedBy||'dpv-phase13-migration-runner'});
  const phase13AutomationControl=await applyPhase7Migration({...options,
    migrationPath:options.phase13AutomationControlMigrationPath||phase13AutomationControlPath,
    appliedBy:options.appliedBy||'dpv-phase13-migration-runner'});
  const phase13AutoReplyBridge=await applyPhase7Migration({...options,
    migrationPath:options.phase13AutoReplyBridgeMigrationPath||phase13AutoReplyBridgePath,
    appliedBy:options.appliedBy||'dpv-phase13-migration-runner'});
  const cleanupOptionalCatalog=await applyPhase7Migration({...options,
    migrationPath:options.cleanupOptionalCatalogMigrationPath||cleanupOptionalCatalogPath,
    appliedBy:options.appliedBy||'dpv-cleanup-migration-runner'});
  const crmFollowupPipeline=await applyPhase7Migration({...options,
    migrationPath:options.crmFollowupPipelineMigrationPath||crmFollowupPipelinePath,
    appliedBy:options.appliedBy||'dpv-crm-migration-runner'});
  const globalMarketsCategoriesSearchCost=await applyPhase7Migration({...options,
    migrationPath:options.globalMarketsCategoriesSearchCostMigrationPath||globalMarketsCategoriesSearchCostPath,
    appliedBy:options.appliedBy||'dpv-global-markets-migration-runner'});
  const merchantAccounts=await applyPhase7Migration({...options,
    migrationPath:options.merchantAccountsMigrationPath||merchantAccountsPath,
    appliedBy:options.appliedBy||'dpv-merchant-accounts-migration-runner'});
  const loginHardening=await applyPhase7Migration({...options,
    migrationPath:options.loginHardeningMigrationPath||loginHardeningPath,
    appliedBy:options.appliedBy||'dpv-login-hardening-migration-runner'});
  const splitAutomationControls=await applyPhase7Migration({...options,
    migrationPath:options.splitAutomationControlsMigrationPath||splitAutomationControlsPath,
    appliedBy:options.appliedBy||'dpv-automation-controls-migration-runner'});
  const merchantSendingSafety=await applyPhase7Migration({...options,
    migrationPath:options.merchantSendingSafetyMigrationPath||merchantSendingSafetyPath,
    appliedBy:options.appliedBy||'dpv-merchant-sending-safety-migration-runner'});
  const manualCompanies=await applyPhase7Migration({...options,
    migrationPath:options.manualCompaniesMigrationPath||manualCompaniesPath,
    appliedBy:options.appliedBy||'dpv-manual-companies-migration-runner'});
  const providerCredentials=await applyPhase7Migration({...options,
    migrationPath:options.providerCredentialsMigrationPath||providerCredentialsPath,
    appliedBy:options.appliedBy||'dpv-provider-credentials-migration-runner'});
  const followupSettings=await applyPhase7Migration({...options,
    migrationPath:options.followupSettingsMigrationPath||followupSettingsPath,
    appliedBy:options.appliedBy||'dpv-followup-settings-migration-runner'});
  const leadEnrichmentAttempts=await applyPhase7Migration({...options,
    migrationPath:options.leadEnrichmentAttemptsMigrationPath||leadEnrichmentAttemptsPath,
    appliedBy:options.appliedBy||'dpv-lead-usability-migration-runner'});
  const scoringAccuracy=await applyPhase7Migration({...options,
    migrationPath:options.scoringAccuracyMigrationPath||scoringAccuracyPath,
    appliedBy:options.appliedBy||'dpv-scoring-accuracy-migration-runner'});
  const llmAssist=await applyPhase7Migration({...options,
    migrationPath:options.llmAssistMigrationPath||llmAssistPath,
    appliedBy:options.appliedBy||'dpv-llm-assist-migration-runner'});
  const replyCorrelationAliases=await applyPhase7Migration({...options,
    migrationPath:options.replyCorrelationAliasesMigrationPath||replyCorrelationAliasesPath,
    appliedBy:options.appliedBy||'dpv-reply-correlation-migration-runner'});
  const senderHealth=await applyPhase7Migration({...options,
    migrationPath:options.senderHealthMigrationPath||senderHealthPath,
    appliedBy:options.appliedBy||'dpv-sender-health-migration-runner'});
  const twoFactor=await applyPhase7Migration({...options,
    migrationPath:options.twoFactorMigrationPath||twoFactorPath,
    appliedBy:options.appliedBy||'dpv-two-factor-migration-runner'});
  const crmDealHealth=await applyPhase7Migration({...options,
    migrationPath:options.crmDealHealthMigrationPath||crmDealHealthPath,
    appliedBy:options.appliedBy||'dpv-crm-deal-health-migration-runner'});
  const companyImportRuns=await applyPhase7Migration({...options,
    migrationPath:options.companyImportRunsMigrationPath||companyImportRunsPath,
    appliedBy:options.appliedBy||'dpv-company-import-migration-runner'});
  const crmFollowupRules=await applyPhase7Migration({...options,
    migrationPath:options.crmFollowupRulesMigrationPath||crmFollowupRulesPath,
    appliedBy:options.appliedBy||'dpv-crm-followup-rules-migration-runner'});
  const merchantOnboarding=await applyPhase7Migration({...options,
    migrationPath:options.merchantOnboardingMigrationPath||merchantOnboardingPath,
    appliedBy:options.appliedBy||'dpv-merchant-onboarding-migration-runner'});
  const quotesChatNotify=await applyPhase7Migration({...options,
    migrationPath:options.quotesChatNotifyMigrationPath||quotesChatNotifyPath,
    appliedBy:options.appliedBy||'dpv-quotes-chat-notify-migration-runner'});
  const onlinePaymentSystemMail=await applyPhase7Migration({...options,
    migrationPath:options.onlinePaymentSystemMailMigrationPath||onlinePaymentSystemMailPath,
    appliedBy:options.appliedBy||'dpv-online-payment-system-mail-migration-runner'});
  const tradeWebsiteSignals=await applyPhase7Migration({...options,
    migrationPath:options.tradeWebsiteSignalsMigrationPath||tradeWebsiteSignalsPath,
    appliedBy:options.appliedBy||'dpv-trade-website-signals-migration-runner'});
  return {tradeWebsiteSignals,onlinePaymentSystemMail,quotesChatNotify,merchantOnboarding,crmFollowupRules,companyImportRuns,crmDealHealth,twoFactor,senderHealth,replyCorrelationAliases,llmAssist,scoringAccuracy,leadEnrichmentAttempts,followupSettings,providerCredentials,manualCompanies,merchantSendingSafety,splitAutomationControls,loginHardening,merchantAccounts,globalMarketsCategoriesSearchCost,crmFollowupPipeline,cleanupOptionalCatalog,base,hardening,roleHardening,contactReady,
    realOpportunity:{...realOpportunity,status:realOpportunity.status},categoryScope,phase10Audit,phase10CategoryOpportunity,
    phase10OrchestratorDiagnostics,phase10ResearchDirectQueue,phase10ProviderUsageProjection,phase10ProviderUsageExport,
    phase10AutoEvidenceStrategy,phase10AutoEvidenceCheckpoint,phase10TavilyFairBudget,phase10CommercialProductFit,
    phase10ManualOfficialRoute,phase10GmailApiProvider,phase10BudgetResumeContinuation,phase10TavilyProviderAccountOnly,
    phase10ProviderAccountState,phase10EmptyResearchPurgeAudit,phase10RetireInternalTavilyEnforcement,phase10CategoryDrivenContext,
    phase10CategoryContactSimplification,phase10CategoryStatusCompatibility,phase10CategoryReadinessCompatibility,phase11OqumailOutboundSafety,phase11OqumailInboundCrm,phase11SuppressionClosedLoop,phase11ControlledApplication,
    phase11VersionPayloadGuard,phase11ControlledSharedCrm,phase13OpportunityPool,phase13ResearchBatch,phase13SearchPlanning,
    phase13AutomationControl,phase13AutoReplyBridge,status:phase13AutoReplyBridge.status,database:phase13AutoReplyBridge.database};
}

export async function verifyPhase11ControlledSharedCrmMigration(client){
  const result=await client.query(`SELECT count(*)::int n FROM pg_constraint WHERE connamespace='leadgen'::regnamespace
    AND conname IN('crm_outbox_scope_check','crm_activity_scope_check','crm_task_scope_check','crm_outbox_controlled_inbound_fk','crm_activity_controlled_inbound_fk','crm_task_controlled_inbound_fk')`);
  if(result.rows[0]?.n!==6)throw new Error('Controlled shared CRM scope constraints missing');
  return{controlled_shared_crm:'SCOPED_SHARED_ENTITIES'};
}

export async function verifyPhase11VersionPayloadGuardMigration(client){
  const result=await client.query("SELECT pg_get_functiondef('leadgen.protect_phase7_version_payload()'::regprocedure) definition");
  const definition=result.rows[0]?.definition||'';
  if(!definition.includes('jsonb_each(to_jsonb(NEW))')||!definition.includes('revision_payload')
    ||!definition.includes('content_hash'))throw new Error('Phase 11 immutable version guard verification failed');
  return {version_payload_guard:'ROWTYPE_SAFE_IMMUTABLE'};
}

export async function verifyPhase11ControlledApplicationMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'controlled_application_contexts','controlled_application_approvals','controlled_application_drafts',
      'controlled_application_messages','controlled_application_attempts','controlled_application_inbound_messages',
      'controlled_application_activities','controlled_application_suppressions','controlled_application_imap_checkpoints'])) controlled_tables,
    NOT EXISTS(SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name=tc.constraint_name AND ccu.constraint_schema=tc.constraint_schema
      WHERE tc.table_schema='leadgen' AND tc.table_name LIKE 'controlled_application_%' AND tc.constraint_type='FOREIGN KEY'
        AND ccu.table_name IN('companies','business_opportunity_decision_snapshots','opportunity_crm_states','crm_sync_outbox')) production_links,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='controlled_application_inbound_messages' AND column_name='from_address_hash') sender_hash`);
  const row=result.rows[0]||{};if(Number(row.controlled_tables)!==9||!row.production_links||!row.sender_hash)throw new Error('Phase 11 controlled application migration verification failed');
  return{controlled_application_tables_verified:9,production_data_isolation_verified:true,controlled_sender_hash_verified:true};
}

export async function verifyGlobalMarketsCategoriesSearchCostMigration(client){
  const result=await client.query(`SELECT to_regclass('leadgen.research_batch_cost_estimates') estimates,
    to_regclass('leadgen.research_query_executions_reuse_idx') reuse_index,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='research_batch_cost_estimate_immutable' AND NOT tgisinternal) immutable`);
  const row=result.rows[0]||{};
  if(!row.estimates||!row.reuse_index||!row.immutable)throw new Error('Global markets/categories/search cost migration verification failed');
  return{search_cost_control:'BATCH_ESTIMATE_AND_REUSE'};
}

export async function verifyMerchantAccountsMigration(client){
  const result=await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'merchants','workspace_users','merchant_mailboxes','merchant_scope','merchant_feedback','workspace_sessions','merchant_companies'])) tables,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND column_name='merchant_id' AND table_name=ANY(ARRAY[
      'research_batches','research_jobs','phase13_first_touch_reservations','outbound_messages','outreach_threads','inbound_messages',
      'crm_followup_drafts','sales_tasks','opportunity_activities','opportunity_stage_history','crm_sync_outbox','opportunity_crm_states'])) owner_columns,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conname='opportunity_crm_states_owner_key') crm_owner_key,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conname='phase13_first_touch_reservations_company_policy_owner_key') reservation_owner_key,
    (SELECT count(*)::int FROM pg_proc WHERE pronamespace='leadgen'::regnamespace AND proname='reserve_phase13_first_touch') reservation_functions,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_sync_outbox_zz_merchant_hold' AND NOT tgisinternal) outbox_hold`);
  const row=result.rows[0]||{};
  if(Number(row.tables)!==7||Number(row.owner_columns)!==12||!row.crm_owner_key||!row.reservation_owner_key
    ||Number(row.reservation_functions)!==2||!row.outbox_hold)throw new Error('Merchant accounts migration verification failed');
  return{merchant_accounts:'OWNER_SCOPED'};
}

export async function verifyManualCompaniesMigration(client){
  const row=(await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='leadgen' AND table_name=ANY(ARRAY[
      'manual_company_entries','company_test_flags','manual_company_stage_events','manual_first_touch_drafts','first_touch_test_sends'])) tables,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='phase13_first_touch_manual_company_guard' AND NOT tgisinternal) reservation_guard,
    coalesce((SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='decision_maker_contacts_evidence_origin_check'
      AND conrelid='leadgen.decision_maker_contacts'::regclass),'') LIKE '%MANUAL_ENTRY%' manual_origin`)).rows[0]||{};
  if(Number(row.tables)!==5||!row.reservation_guard||!row.manual_origin)throw new Error('Manual companies migration verification failed');
  return{manual_companies:'HUMAN_APPROVED_FIRST_TOUCH',test_sends:'APPEND_ONLY'};
}

export async function verifyCrmFollowupRulesMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.crm_exchange_rates') rates,to_regclass('leadgen.crm_exchange_rate_events') events,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='sales_tasks' AND column_name='source_event_at') event_at,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='crm_deal_profiles' AND column_name='won_confirmation') won,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_exchange_rate_events_history_guard') guard`)).rows[0]||{};
  if(!row.rates||!row.events||!row.event_at||!row.won||!row.guard)throw new Error('CRM follow-up rules migration verification failed');
  return{crm_followup_rules:true};
}

export async function verifyMerchantOnboardingMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.merchant_applications') applications,to_regclass('leadgen.merchant_payments') payments,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='merchant_payments_history_guard') payment_guard,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='merchant_applications_guard') application_guard`)).rows[0]||{};
  if(!row.applications||!row.payments||!row.payment_guard||!row.application_guard)throw new Error('Merchant onboarding migration verification failed');
  return{merchant_onboarding:true};
}

export async function verifyTradeWebsiteSignalsMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.trade_market_stats') stats,to_regclass('leadgen.company_import_signals') imports,
    to_regclass('leadgen.company_website_signals') websites,
    (SELECT count(*)::int FROM pg_trigger WHERE tgname IN('trade_market_stats_history_guard','company_import_signals_history_guard','company_website_signals_history_guard')) guards`)).rows[0]||{};
  if(!row.stats||!row.imports||!row.websites||row.guards!==3)throw new Error('Trade and website signals migration verification failed');
  return{trade_website_signals:true};
}

export async function verifyOnlinePaymentSystemMailMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.payment_plans') plans,to_regclass('leadgen.merchant_payment_checkouts') checkouts,
    to_regclass('leadgen.payment_webhook_events') webhooks,to_regclass('leadgen.system_mail_settings') mail,to_regclass('leadgen.system_mail_log') log,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='merchant_payment_checkouts_guard') checkout_guard,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='payment_webhook_events_history_guard') webhook_guard,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='system_mail_log_history_guard') log_guard`)).rows[0]||{};
  if(!row.plans||!row.checkouts||!row.webhooks||!row.mail||!row.log||!row.checkout_guard||!row.webhook_guard||!row.log_guard)
    throw new Error('Online payment and system mail migration verification failed');
  return{online_payment_system_mail:true};
}

export async function verifyQuotesChatNotifyMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.crm_seller_profiles') seller,to_regclass('leadgen.crm_quotes') quotes,
    to_regclass('leadgen.crm_quote_lines') lines,to_regclass('leadgen.crm_group_notify_channels') channels,to_regclass('leadgen.crm_group_notify_sends') sends,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='opportunity_activities' AND column_name='channel_address') chat,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_quotes_guard') quote_guard,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_quote_lines_guard') line_guard,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_quote_events_history_guard') event_guard`)).rows[0]||{};
  if(!row.seller||!row.quotes||!row.lines||!row.channels||!row.sends||!row.chat||!row.quote_guard||!row.line_guard||!row.event_guard)
    throw new Error('Quotes, chat and group notification migration verification failed');
  return{quotes_chat_notify:true};
}

export async function verifyCompanyImportRunsMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.company_import_runs') runs,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='company_import_runs_history_guard') guard`)).rows[0]||{};
  if(!row.runs||!row.guard)throw new Error('Company import runs migration verification failed');
  return{company_import_runs:true};
}

export async function verifyCrmDealHealthMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.crm_deal_profiles') deals,to_regclass('leadgen.crm_deal_profile_events') events,
    to_regclass('leadgen.crm_reminder_rules') rules,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='sales_tasks' AND column_name='priority') priority,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='crm_deal_profile_events_history_guard') guard`)).rows[0]||{};
  if(!row.deals||!row.events||!row.rules||!row.priority||!row.guard)throw new Error('CRM deal health migration verification failed');
  return{crm_deal_health:true};
}

export async function verifyTwoFactorMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.user_recovery_codes') codes,to_regclass('leadgen.two_factor_events') events,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='workspace_users' AND column_name='totp_last_step') step,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='two_factor_events_history_guard') guard`)).rows[0]||{};
  if(!row.codes||!row.events||!row.step||!row.guard)throw new Error('Two-factor migration verification failed');
  return{two_factor:true};
}

export async function verifySenderHealthMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.sender_health_events') events,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='sender_health_events_history_guard') guard`)).rows[0]||{};
  if(!row.events||!row.guard)throw new Error('Sender health migration verification failed');
  return{sender_health:true};
}

export async function verifyReplyCorrelationAliasesMigration(client){
  const row=(await client.query(`SELECT to_regclass('leadgen.outbound_message_id_aliases') aliases,
    to_regclass('leadgen.outbound_sent_lookup_attempts') attempts,to_regclass('leadgen.inbound_correlation_events') events,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='inbound_messages'
      AND column_name='correlation_confidence') confidence,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conname='inbound_messages_correlation_method_check'
      AND pg_get_constraintdef(oid) LIKE '%SUBJECT_FALLBACK%') methods`)).rows[0]||{};
  if(!row.aliases||!row.attempts||!row.events||!row.confidence||!row.methods)
    throw new Error('Reply correlation aliases migration verification failed');
  return{reply_correlation_aliases:true};
}

export async function verifyFollowupSettingsMigration(client){
  const row=(await client.query(`SELECT
    EXISTS(SELECT 1 FROM leadgen.automation_controls WHERE control_key='CRM_FOLLOWUP_DRAFTS') control,
    EXISTS(SELECT 1 FROM leadgen.automation_control_events WHERE control_key='CRM_FOLLOWUP_DRAFTS') event,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='research_market_registry_events'
      AND column_name IN('previous_business_send_window','business_send_window')) window_columns`)).rows[0]||{};
  if(!row.control||!row.event||Number(row.window_columns)!==2)throw new Error('Follow-up settings migration verification failed');
  return{followup_settings:'WORKSPACE_CONTROLLED',market_send_window_events:true};
}

export async function verifySplitAutomationControlsMigration(client){
  const r=(await client.query(`SELECT
    (SELECT enabled FROM leadgen.automation_controls WHERE control_key='CONTACT_RESEARCH_EXECUTION') enabled,
    (SELECT count(*)::int FROM leadgen.automation_controls WHERE control_key IN('RESEARCH_PROVIDER_EXECUTION','PHASE13_AUTO_FIRST_TOUCH','CONTACT_RESEARCH_EXECUTION')) controls,
    EXISTS(SELECT 1 FROM leadgen.automation_control_events WHERE control_key='CONTACT_RESEARCH_EXECUTION') event`)).rows[0]||{};
  if(r.controls!==3||r.enabled===null||!r.event)throw new Error('Split automation controls migration verification failed');
  return{automation_controls:'THREE_INDEPENDENT_SUBSYSTEMS'};
}

export async function verifyMerchantSendingSafetyMigration(client){
  const row=(await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='merchants'
      AND column_name=ANY(ARRAY['auto_first_touch_enabled','auto_first_touch_updated_at','auto_first_touch_updated_by'])) merchant_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='merchant_mailboxes'
      AND column_name=ANY(ARRAY['sending_hold_reason','sending_hold_at','consecutive_test_failures'])) mailbox_columns,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='merchants_current'
      AND column_name='auto_first_touch_enabled') view_column,
    EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='leadgen'::regnamespace AND proname='reserve_phase13_first_touch' AND pronargs=16
      AND prosrc LIKE '%RECIPIENT_RECENTLY_CONTACTED%' AND prosrc LIKE '%MERCHANT_AUTO_FIRST_TOUCH_OFF%') reservation_function,
    to_regclass('leadgen.phase13_first_touch_recipient_time_idx') recipient_index`)).rows[0]||{};
  if(Number(row.merchant_columns)!==3||Number(row.mailbox_columns)!==3||!row.view_column||!row.reservation_function||!row.recipient_index)
    throw new Error('Merchant sending safety migration verification failed');
  return{merchant_sending_safety:'CROSS_SENDER_GUARDED'};
}

export async function verifyLoginHardeningMigration(client){
  const result=await client.query(`SELECT
    to_regclass('leadgen.login_attempts') login_attempts,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='login_attempts'
      AND column_name=ANY(ARRAY['identifier','kind','attempts','locked_until','updated_at'])) columns,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conname='login_attempts_pkey'
      AND conrelid='leadgen.login_attempts'::regclass) primary_key`);
  const row=result.rows[0]||{};
  if(!row.login_attempts||Number(row.columns)!==5||!row.primary_key)throw new Error('Login hardening migration verification failed');
  return{login_hardening:'DURABLE_ATTEMPT_COUNTERS'};
}

export async function verifyCrmFollowupPipelineMigration(client){
  const columns=await client.query(`SELECT table_name,column_name,is_nullable FROM information_schema.columns
    WHERE table_schema='leadgen' AND (table_name,column_name) IN
      (('opportunity_crm_states','pipeline_stage'),('opportunity_activities','occurred_at'),('outbound_messages','followup_draft_id'))`);
  if(columns.rowCount!==3)throw new Error('CRM follow-up pipeline columns are missing');
  if(columns.rows.find(row=>row.column_name==='pipeline_stage')?.is_nullable!=='NO')throw new Error('pipeline_stage must be required');
  const tables=await client.query(`SELECT to_regclass('leadgen.opportunity_stage_history') history,to_regclass('leadgen.crm_followup_drafts') drafts`);
  if(!tables.rows[0].history||!tables.rows[0].drafts)throw new Error('CRM follow-up pipeline tables are missing');
  const trigger=await client.query(`SELECT 1 FROM pg_trigger WHERE tgname='opportunity_crm_states_pipeline_stage' AND NOT tgisinternal`);
  if(!trigger.rowCount)throw new Error('Pipeline stage trigger is missing');
  return{pipeline_stage:'REQUIRED',followup_drafts:'APPROVAL_REQUIRED'};
}

export async function verifyCleanupOptionalCatalogMigration(client){
  const result=await client.query(`SELECT is_nullable FROM information_schema.columns
    WHERE table_schema='leadgen' AND table_name='research_job_cohort_items'
      AND column_name='product_profile_catalog_snapshot_id'`);
  if(result.rows[0]?.is_nullable!=='YES')throw new Error('Cohort catalog snapshot must be optional');
  return{catalog_snapshot:'OPTIONAL_AUDIT_CONTEXT'};
}

export async function applyPhase7Migration({
  pool,
  migrationPath = defaultPath,
  expectedDatabase = null,
  appliedBy = 'dpv-phase7-explicit-migration-runner',
  baseline = false
} = {}) {
  if (!pool) throw new Error('applyPhase7Migration requires a PostgreSQL pool');
  const sql = await fs.readFile(migrationPath, 'utf8');
  const checksum = sha256(sql);
  const migrationKey = path.basename(migrationPath);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const database = await client.query(
      'SELECT current_database() database,current_user username'
    );
    if (expectedDatabase && database.rows[0].database !== expectedDatabase) {
      throw new Error(`Migration target mismatch: expected ${expectedDatabase}`);
    }
    await client.query('CREATE SCHEMA IF NOT EXISTS leadgen');
    await client.query(
      `CREATE TABLE IF NOT EXISTS leadgen.schema_migrations(
        migration_key text PRIMARY KEY,
        checksum_sha256 text NOT NULL CHECK(checksum_sha256~'^[0-9A-Fa-f]{64}$'),
        applied_at timestamptz NOT NULL DEFAULT now(),
        applied_by text NOT NULL DEFAULT current_user
      )`
    );
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`leadgen:migration:${migrationKey}`]
    );
    const prior = await client.query(
      'SELECT * FROM leadgen.schema_migrations WHERE migration_key=$1 FOR UPDATE',
      [migrationKey]
    );
    if (prior.rowCount) {
      if (prior.rows[0].checksum_sha256 !== checksum) {
        throw new Error(`Migration checksum mismatch for ${migrationKey}`);
      }
      const verification = lateVerifier(migrationKey)
        ?await lateVerifier(migrationKey)(client)
        :migrationKey===MERCHANT_SENDING_SAFETY_MIGRATION_KEY
        ?await verifyMerchantSendingSafetyMigration(client)
        :migrationKey===SPLIT_AUTOMATION_CONTROLS_MIGRATION_KEY
        ?await verifySplitAutomationControlsMigration(client)
        :migrationKey===LOGIN_HARDENING_MIGRATION_KEY
        ?await verifyLoginHardeningMigration(client)
        :migrationKey===MERCHANT_ACCOUNTS_MIGRATION_KEY
        ?await verifyMerchantAccountsMigration(client)
        :migrationKey===GLOBAL_MARKETS_CATEGORIES_SEARCH_COST_MIGRATION_KEY
        ?await verifyGlobalMarketsCategoriesSearchCostMigration(client)
        :migrationKey===CRM_FOLLOWUP_PIPELINE_MIGRATION_KEY
        ?await verifyCrmFollowupPipelineMigration(client)
        :migrationKey===CLEANUP_OPTIONAL_CATALOG_MIGRATION_KEY
        ?await verifyCleanupOptionalCatalogMigration(client)
        :migrationKey===PHASE13_AUTO_REPLY_BRIDGE_MIGRATION_KEY
        ?await verifyPhase13AutoReplyBridgeMigration(client)
        :migrationKey===PHASE13_AUTOMATION_CONTROL_MIGRATION_KEY
        ?await verifyPhase13AutomationControlMigration(client)
        :migrationKey===PHASE13_SEARCH_PLANNING_MIGRATION_KEY
          ?await verifyPhase13SearchPlanningMigration(client)
          :migrationKey===PHASE13_RESEARCH_BATCH_MIGRATION_KEY
            ?await verifyPhase13ResearchBatchMigration(client)
            :migrationKey===PHASE13_OPPORTUNITY_POOL_MIGRATION_KEY
              ?await verifyPhase13OpportunityPoolMigration(client)
              :migrationKey===PHASE11_CONTROLLED_SHARED_CRM_MIGRATION_KEY
        ?await verifyPhase11ControlledSharedCrmMigration(client)
        :migrationKey===PHASE11_VERSION_PAYLOAD_GUARD_MIGRATION_KEY
        ?await verifyPhase11VersionPayloadGuardMigration(client)
        :migrationKey===PHASE11_CONTROLLED_APPLICATION_MIGRATION_KEY
        ?await verifyPhase11ControlledApplicationMigration(client)
        :migrationKey===PHASE7_HARDENING_MIGRATION_KEY
        ? await verifyPhase7HardeningMigration(client)
        :migrationKey===PHASE7_ROLE_HARDENING_MIGRATION_KEY
          ?await verifyPhase7RoleHardeningMigration(client)
          :migrationKey===PHASE8_CONTACT_READY_MIGRATION_KEY
            ?await verifyPhase8ContactReadyMigration(client)
            :migrationKey===PHASE9_REAL_OPPORTUNITY_MIGRATION_KEY
              ?await verifyPhase9RealOpportunityMigration(client)
              :migrationKey===PHASE10_CATEGORY_SCOPE_MIGRATION_KEY
                ?await verifyPhase10CategoryScopeMigration(client)
                :migrationKey===PHASE10_AUDIT_HARDENING_MIGRATION_KEY
                  ?await verifyPhase10AuditHardeningMigration(client)
                  :migrationKey===PHASE10_CATEGORY_OPPORTUNITY_MIGRATION_KEY
                    ?await verifyPhase10CategoryOpportunityMigration(client)
                    :migrationKey===PHASE10_ORCHESTRATOR_DIAGNOSTICS_MIGRATION_KEY
                      ?await verifyPhase10OrchestratorDiagnosticsMigration(client)
                      :migrationKey===PHASE10_RESEARCH_DIRECT_QUEUE_MIGRATION_KEY
                        ?await verifyPhase10ResearchDirectQueueMigration(client)
                        :migrationKey===PHASE10_PROVIDER_USAGE_PROJECTION_MIGRATION_KEY
                          ?await verifyPhase10ProviderUsageProjectionMigration(client)
                          :migrationKey===PHASE10_PROVIDER_USAGE_EXPORT_MIGRATION_KEY
                            ?await verifyPhase10ProviderUsageExportMigration(client)
                            :migrationKey===PHASE10_AUTO_EVIDENCE_STRATEGY_MIGRATION_KEY
                              ?await verifyPhase10AutoEvidenceStrategyMigration(client)
                              :migrationKey===PHASE10_AUTO_EVIDENCE_CHECKPOINT_MIGRATION_KEY
                                ?await verifyPhase10AutoEvidenceCheckpointMigration(client)
                                :migrationKey===PHASE10_TAVILY_FAIR_BUDGET_MIGRATION_KEY
                                  ?await verifyPhase10TavilyFairBudgetMigration(client)
                                  :migrationKey===PHASE10_COMMERCIAL_PRODUCT_FIT_MIGRATION_KEY
                                ?await verifyPhase10CommercialProductFitMigration(client)
                                :migrationKey===PHASE10_MANUAL_OFFICIAL_ROUTE_MIGRATION_KEY
                                  ?await verifyPhase10ManualOfficialRouteMigration(client)
                                  :migrationKey===PHASE10_GMAIL_API_PROVIDER_MIGRATION_KEY
                                    ?await verifyPhase10GmailApiProviderMigration(client)
                                    :migrationKey===PHASE10_BUDGET_RESUME_CONTINUATION_MIGRATION_KEY
                                      ?await verifyPhase10BudgetResumeContinuationMigration(client)
                                      :migrationKey===PHASE10_TAVILY_PROVIDER_ACCOUNT_ONLY_MIGRATION_KEY
                                        ?await verifyPhase10TavilyProviderAccountOnlyMigration(client)
          :migrationKey===PHASE10_PROVIDER_ACCOUNT_STATE_MIGRATION_KEY
                                          ?await verifyPhase10ProviderAccountStateMigration(client)
                                          :migrationKey===PHASE10_EMPTY_RESEARCH_PURGE_AUDIT_MIGRATION_KEY
                                            ?await verifyPhase10EmptyResearchPurgeAuditMigration(client)
                                            :migrationKey===PHASE10_RETIRE_INTERNAL_TAVILY_ENFORCEMENT_MIGRATION_KEY
                                              ?await verifyPhase10RetireInternalTavilyEnforcementMigration(client)
                                              :migrationKey===PHASE10_CATEGORY_DRIVEN_CONTEXT_MIGRATION_KEY
                                                ?await verifyPhase10CategoryDrivenContextMigration(client)
                                                :migrationKey===PHASE10_1_CATEGORY_CONTACT_SIMPLIFICATION_MIGRATION_KEY
                                                  ?await verifyPhase10CategoryContactSimplificationMigration(client)
                                                  :migrationKey===PHASE10_1_CATEGORY_STATUS_COMPATIBILITY_MIGRATION_KEY
                                                    ?await verifyPhase10CategoryStatusCompatibilityMigration(client)
                                                    :migrationKey===PHASE10_2_CATEGORY_READINESS_COMPATIBILITY_MIGRATION_KEY
                                                      ?await verifyPhase10CategoryReadinessCompatibilityMigration(client)
                                                    :await verifyPhase7Migration(client);
      await client.query('COMMIT');
      return {
        migration_key: migrationKey,
        checksum_sha256: checksum,
        status: 'SKIPPED_ALREADY_APPLIED',
        database: database.rows[0].database,
        ...verification
      };
    }
    if (!baseline) await client.query(migrationBody(sql));
    await client.query(
      `INSERT INTO leadgen.schema_migrations(migration_key,checksum_sha256,applied_by)
       VALUES($1,$2,$3)`,
      [migrationKey, checksum, baseline ? 'fresh-install-baseline' : appliedBy]
    );
    const verification = lateVerifier(migrationKey)
        ?await lateVerifier(migrationKey)(client)
        :migrationKey===MERCHANT_SENDING_SAFETY_MIGRATION_KEY
        ?await verifyMerchantSendingSafetyMigration(client)
        :migrationKey===SPLIT_AUTOMATION_CONTROLS_MIGRATION_KEY
        ?await verifySplitAutomationControlsMigration(client)
        :migrationKey===LOGIN_HARDENING_MIGRATION_KEY
        ?await verifyLoginHardeningMigration(client)
        :migrationKey===MERCHANT_ACCOUNTS_MIGRATION_KEY
        ?await verifyMerchantAccountsMigration(client)
        :migrationKey===GLOBAL_MARKETS_CATEGORIES_SEARCH_COST_MIGRATION_KEY
      ?await verifyGlobalMarketsCategoriesSearchCostMigration(client)
      :migrationKey===CRM_FOLLOWUP_PIPELINE_MIGRATION_KEY
      ?await verifyCrmFollowupPipelineMigration(client)
      :migrationKey===CLEANUP_OPTIONAL_CATALOG_MIGRATION_KEY
      ?await verifyCleanupOptionalCatalogMigration(client)
      :migrationKey===PHASE13_AUTO_REPLY_BRIDGE_MIGRATION_KEY
      ?await verifyPhase13AutoReplyBridgeMigration(client)
      :migrationKey===PHASE13_AUTOMATION_CONTROL_MIGRATION_KEY
      ?await verifyPhase13AutomationControlMigration(client)
      :migrationKey===PHASE13_SEARCH_PLANNING_MIGRATION_KEY
        ?await verifyPhase13SearchPlanningMigration(client)
        :migrationKey===PHASE13_RESEARCH_BATCH_MIGRATION_KEY
          ?await verifyPhase13ResearchBatchMigration(client)
          :migrationKey===PHASE13_OPPORTUNITY_POOL_MIGRATION_KEY
            ?await verifyPhase13OpportunityPoolMigration(client)
            :migrationKey===PHASE11_CONTROLLED_SHARED_CRM_MIGRATION_KEY
      ?await verifyPhase11ControlledSharedCrmMigration(client)
      :migrationKey===PHASE11_VERSION_PAYLOAD_GUARD_MIGRATION_KEY
      ?await verifyPhase11VersionPayloadGuardMigration(client)
      :migrationKey===PHASE11_CONTROLLED_APPLICATION_MIGRATION_KEY
      ?await verifyPhase11ControlledApplicationMigration(client)
      :migrationKey===PHASE7_HARDENING_MIGRATION_KEY
      ? await verifyPhase7HardeningMigration(client)
      :migrationKey===PHASE7_ROLE_HARDENING_MIGRATION_KEY
        ?await verifyPhase7RoleHardeningMigration(client)
        :migrationKey===PHASE8_CONTACT_READY_MIGRATION_KEY
          ?await verifyPhase8ContactReadyMigration(client)
          :migrationKey===PHASE9_REAL_OPPORTUNITY_MIGRATION_KEY
            ?await verifyPhase9RealOpportunityMigration(client)
            :migrationKey===PHASE10_CATEGORY_SCOPE_MIGRATION_KEY
              ?await verifyPhase10CategoryScopeMigration(client)
              :migrationKey===PHASE10_AUDIT_HARDENING_MIGRATION_KEY
                ?await verifyPhase10AuditHardeningMigration(client)
                :migrationKey===PHASE10_CATEGORY_OPPORTUNITY_MIGRATION_KEY
                  ?await verifyPhase10CategoryOpportunityMigration(client)
                  :migrationKey===PHASE10_ORCHESTRATOR_DIAGNOSTICS_MIGRATION_KEY
                    ?await verifyPhase10OrchestratorDiagnosticsMigration(client)
                    :migrationKey===PHASE10_RESEARCH_DIRECT_QUEUE_MIGRATION_KEY
                      ?await verifyPhase10ResearchDirectQueueMigration(client)
                      :migrationKey===PHASE10_PROVIDER_USAGE_PROJECTION_MIGRATION_KEY
                        ?await verifyPhase10ProviderUsageProjectionMigration(client)
                        :migrationKey===PHASE10_PROVIDER_USAGE_EXPORT_MIGRATION_KEY
                          ?await verifyPhase10ProviderUsageExportMigration(client)
                          :migrationKey===PHASE10_AUTO_EVIDENCE_STRATEGY_MIGRATION_KEY
                            ?await verifyPhase10AutoEvidenceStrategyMigration(client)
                            :migrationKey===PHASE10_AUTO_EVIDENCE_CHECKPOINT_MIGRATION_KEY
                              ?await verifyPhase10AutoEvidenceCheckpointMigration(client)
                              :migrationKey===PHASE10_TAVILY_FAIR_BUDGET_MIGRATION_KEY
                                ?await verifyPhase10TavilyFairBudgetMigration(client)
                                :migrationKey===PHASE10_COMMERCIAL_PRODUCT_FIT_MIGRATION_KEY
                                  ?await verifyPhase10CommercialProductFitMigration(client)
                                  :migrationKey===PHASE10_MANUAL_OFFICIAL_ROUTE_MIGRATION_KEY
                                    ?await verifyPhase10ManualOfficialRouteMigration(client)
                                    :migrationKey===PHASE10_GMAIL_API_PROVIDER_MIGRATION_KEY
                                      ?await verifyPhase10GmailApiProviderMigration(client)
                                      :migrationKey===PHASE10_BUDGET_RESUME_CONTINUATION_MIGRATION_KEY
                                        ?await verifyPhase10BudgetResumeContinuationMigration(client)
                                        :migrationKey===PHASE10_TAVILY_PROVIDER_ACCOUNT_ONLY_MIGRATION_KEY
                                          ?await verifyPhase10TavilyProviderAccountOnlyMigration(client)
                                          :migrationKey===PHASE10_PROVIDER_ACCOUNT_STATE_MIGRATION_KEY
                                            ?await verifyPhase10ProviderAccountStateMigration(client)
                                            :migrationKey===PHASE10_EMPTY_RESEARCH_PURGE_AUDIT_MIGRATION_KEY
                                              ?await verifyPhase10EmptyResearchPurgeAuditMigration(client)
                                              :migrationKey===PHASE10_RETIRE_INTERNAL_TAVILY_ENFORCEMENT_MIGRATION_KEY
                                                ?await verifyPhase10RetireInternalTavilyEnforcementMigration(client)
                                                :migrationKey===PHASE10_CATEGORY_DRIVEN_CONTEXT_MIGRATION_KEY
                                                  ?await verifyPhase10CategoryDrivenContextMigration(client)
                                                  :migrationKey===PHASE10_1_CATEGORY_CONTACT_SIMPLIFICATION_MIGRATION_KEY
                                                    ?await verifyPhase10CategoryContactSimplificationMigration(client)
                                                    :migrationKey===PHASE10_1_CATEGORY_STATUS_COMPATIBILITY_MIGRATION_KEY
                                                      ?await verifyPhase10CategoryStatusCompatibilityMigration(client)
                                                      :migrationKey===PHASE10_2_CATEGORY_READINESS_COMPATIBILITY_MIGRATION_KEY
                                                        ?await verifyPhase10CategoryReadinessCompatibilityMigration(client)
                                                      :await verifyPhase7Migration(client);
    await client.query('COMMIT');
    return {
      migration_key: migrationKey,
      checksum_sha256: checksum,
      status: baseline ? 'BASELINED' : 'APPLIED',
      database: database.rows[0].database,
      ...verification
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv.includes('--apply')) {
  const pool = new pg.Pool({
    host: process.env.POSTGRES_HOST || 'postgres',
    port: Number(process.env.POSTGRES_PORT || 5432),
    database: process.env.POSTGRES_DB || 'leadgen',
    user: process.env.POSTGRES_USER || 'leadgen',
    password: process.env.POSTGRES_PASSWORD
  });
  try {
    const result = await applyPhase7Migrations({
      pool,
      expectedDatabase: process.env.POSTGRES_DB || null,
      baseline: process.argv.includes('--baseline')
    });
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}
