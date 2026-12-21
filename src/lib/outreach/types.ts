export interface ApolloSearchFilters {
  rawQuery: string;
  q_organization_keyword_tags: string[];
  person_locations: string[];
  organization_locations: string[];
  person_seniorities: string[];
  person_titles: string[];
  q_keywords?: string;
}

export type EmailType = "corporate" | "personal";

export type CompanySizeTier = "boutique" | "mid_market" | "enterprise" | "unknown";

export interface OutreachContact {
  personId: string;
  firstName: string;
  lastName: string;
  fullName: string;
  title: string;
  seniority: string;
  email: string | null;
  emailType: EmailType | null;
  emailStatus: string | null;
  linkedinUrl: string | null;
  city: string | null;
  country: string | null;
  companyName: string;
  companyDomain: string | null;
  industry: string | null;
  companyDescription: string | null;
  companySize?: number | null;
  companySizeTier?: CompanySizeTier;
}

export type OutreachAngle =
  | "discreet_hni"
  | "founder_ceo"
  | "finance_investment"
  | "corporate_leader";

export type DraftSource = "gemini" | "backup_template";

export interface DraftedIntroEmail {
  subject: string;
  bodyText: string;
  bodyHtml: string;
  angle: OutreachAngle;
  draftSource?: DraftSource;
}

export type LeadDispatchStatus =
  | "sent"
  | "queued"
  | "dry_run"
  | "skipped_duplicate"
  | "skipped_no_email"
  | "failed";

export interface CampaignLeadResult {
  contact: OutreachContact;
  draft?: DraftedIntroEmail;
  status: LeadDispatchStatus;
  recipientEmail?: string;
  messageId?: string;
  error?: string;
  timestamp: string;
}

export interface CampaignRunSummary {
  runId: string;
  query: string;
  filters: ApolloSearchFilters;
  senderName: string;
  senderEmail: string;
  dryRun: boolean;
  testEmailOverride?: string;
  discoveredCount: number;
  unlockedCount: number;
  sentCount: number;
  queuedCount?: number;
  skippedDuplicateCount: number;
  skippedNoEmailCount: number;
  failedCount: number;
  results: CampaignLeadResult[];
  startedAt: string;
  completedAt: string;
}

export interface QueuedOutreachItem {
  id: string;
  runId: string;
  query: string;
  contact: OutreachContact;
  draft: DraftedIntroEmail;
  recipientEmail: string;
  senderName: string;
  senderEmail: string;
  replyToEmail?: string;
  queuedAt: string;
  status: "queued" | "sent" | "failed";
  sentAt?: string;
  error?: string;
}

export interface DailyStatsEntry {
  companiesFound: string[];
  leadsFound: string[];
  leadsEmailed: number;
  summarySentAt?: string;
  sheetRotated?: boolean;
}

export type SheetRotationMode = "archive_and_clear" | "hard_clear";

export interface SheetLeadRow {
  sentDateIst: string;
  status: "SENT" | "QUEUED" | "FAILED";
  campaignQuery: string;
  contactName: string;
  title: string;
  company: string;
  location: string;
  email: string;
  emailType: string;
  archetypeSource: string;
  subjectLine: string;
  sender: string;
  apolloPersonId: string;
  /** JSON {t: bodyText, h: bodyHtml}, kept so a Sunday-queued mail can be sent later. */
  draft?: string;
}

export interface SheetDailyMetricRow {
  dateIst: string;
  target: number;
  companiesFound: number;
  leadsEmailed: number;
  sheetCleared: "YES" | "NO";
}

export interface SheetSyncState {
  connected: boolean;
  mode: "webhook" | "service_account" | "none";
  sheetUrl: string | null;
  knownEmails: string[];
  knownPersonIds: string[];
  activeRowCount: number;
  archivedRowCount: number;
  sentTodayCount: number;
  companiesTodayCount?: number;
  summaryLoggedToday?: boolean;
  /** Undefined when the deployed Apps Script predates Sunday queuing. */
  queuedCount?: number;
  sentFromQueueTodayCount?: number;
  nextQueued?: SheetLeadRow | null;
  cycleStartedAt: string;
  daysUntilClear: number;
  error?: string;
}

export interface OutreachTargetsConfig {
  targetQueries: string[];
  nextQueryIndex: number;
  dailyTargetMin: number;
  dailyTargetMax: number;
  cycleStartedAt: string;
  lastRotatedAt?: string;
  rotationMode: SheetRotationMode;
}

export type OutreachStreamEvent =
  | {
      type: "status";
      stage: "parsing" | "apollo_search" | "apollo_unlock" | "drafting" | "sending" | "queuing";
      message: string;
    }
  | { type: "filters"; filters: ApolloSearchFilters }
  | { type: "discovered"; count: number }
  | { type: "lead_result"; result: CampaignLeadResult }
  | { type: "complete"; summary: CampaignRunSummary }
  | { type: "error"; message: string };

export interface OutreachRunOptions {
  query: string;
  limit?: number;
  senderName?: string;
  senderEmail?: string;
  replyToEmail?: string;
  testEmailOverride?: string;
  dryRun?: boolean;
  forceSendNow?: boolean;
  queueOnly?: boolean;
  /** Queue into the Google Sheet (with draft) for the next sending day; send nothing. */
  sundayQueue?: boolean;
  revealPersonalEmails?: boolean;
  onEvent?: (event: OutreachStreamEvent) => void;
}
