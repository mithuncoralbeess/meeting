export type OrgRole = 'Board' | 'GM' | 'Coordinator' | 'HOD' | 'Member';
export type ActionStatus =
  | 'Assigned'
  | 'In Progress'
  | 'Blocked'
  | 'Pending Verification'
  | 'Closed'
  | 'Cancelled';
export type ColorState = 'Green' | 'Amber' | 'Red' | 'Grey' | 'Closed' | 'Cancelled';
export type Priority = 'High' | 'Medium' | 'Low';

export interface Department {
  id: string;
  name: string;
  code: string;
  hod_user_id: string | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  title: string;
  org_role: OrgRole;
  department_id: string | null;
  department_name?: string;
  department_code?: string;
  manager_id: string | null;
  avatar_color: string;
  avatar_url?: string | null;
  phone?: string;
  totp_enabled?: number | boolean;
}

export interface OrgSettings {
  id: number;
  org_name: string;
  workweek: 'SUN_THU' | 'MON_FRI';
  timezone: string;
  holidays: string[];
  google_client_id?: string;
  google_allowed_domain?: string;
  turn_urls?: string;
  turn_username?: string;
  turn_credential?: string;
  gemini_api_key?: string;
  whatsapp_enabled?: number | boolean;
  whatsapp_phone_number_id?: string;
  whatsapp_access_token?: string;
  whatsapp_default_country_code?: string;
  public_app_url?: string;
  microsoft_enabled?: number | boolean;
  microsoft_tenant_id?: string;
  microsoft_client_id?: string;
  microsoft_client_secret?: string;
  microsoft_allowed_domain?: string;
  oidc_enabled?: number | boolean;
  oidc_label?: string;
  oidc_issuer?: string;
  oidc_client_id?: string;
  oidc_client_secret?: string;
  oidc_allowed_domain?: string;
  email_enabled?: number | boolean;
  email_from?: string;
  resend_api_key?: string;
  kpi_on_time_target: number;
  kpi_overdue_target: number;
  kpi_avg_days_overdue_target: number;
  kpi_update_compliance_target: number;
  kpi_verification_days_target: number;
}

export interface ProgressLog {
  id: string;
  action_id: string;
  author_id: string;
  author?: User | null;
  percent_complete: number;
  what_was_done: string;
  next_step: string;
  blocker_note: string | null;
  created_at: string;
}

export interface EvidenceItem {
  id: string;
  action_id: string;
  uploaded_by_id: string;
  uploaded_by?: User | null;
  evidence_type: 'file' | 'link' | 'note';
  title: string;
  url_or_path: string | null;
  note: string | null;
  created_at: string;
}

export interface ExtensionRequest {
  id: string;
  action_id: string;
  requested_by_id: string;
  requested_by?: User | null;
  requested_due_date: string;
  reason: string;
  approver_id: string;
  approver?: User | null;
  status: 'Pending' | 'Approved' | 'Rejected';
  decision_note: string | null;
  decided_at: string | null;
  created_at: string;
  action?: ActionPoint | null;
}

export interface SubActionSummary {
  id: string;
  description: string;
  status: ActionStatus;
  percent_complete: number;
  owner: User | null;
  original_due_date: string;
  revised_due_date: string | null;
}

export interface ActionPoint {
  id: string;
  parent_action_id: string | null;
  source_type: 'Meeting' | 'Committee' | 'Audit' | 'Review' | 'Directive';
  meeting_id: string | null;
  source_layer: number | null;
  source_label: string;
  source_date: string;
  description: string;
  owner_id: string;
  coordinator_id: string;
  chair_id: string | null;
  priority: Priority;
  assigned_at: string;
  accepted_at: string | null;
  original_due_date: string;
  revised_due_date: string | null;
  effective_due_date: string;
  status: ActionStatus;
  percent_complete: number;
  blocker_detail: string | null;
  escalated_to_meeting_id: string | null;
  pending_verification_at: string | null;
  closed_by_id: string | null;
  closed_at: string | null;
  cancel_reason: string | null;
  cancelled_by_id: string | null;
  cancelled_at: string | null;
  reassignment_request: {
    requested_by_id: string;
    suggested_owner_id: string | null;
    suggested_due_date: string | null;
    reason: string;
    requested_at: string;
  } | null;
  days_to_due: number;
  days_overdue: number;
  is_overdue: boolean;
  is_active: boolean;
  color_state: ColorState;
  escalation_level: number | null;
  unaccepted_working_days: number;
  verification_waiting_days: number;
  days_since_last_update: number;
  required_update_days: number;
  update_compliant: boolean;
  owner: User | null;
  line_manager: User | null;
  coordinator: User | null;
  chair: User | null;
  closed_by: User | null;
  contributors: User[];
  progress_logs: ProgressLog[];
  evidence: EvidenceItem[];
  extension_requests: ExtensionRequest[];
  sub_actions: SubActionSummary[];
}

export interface AgendaItem {
  id: string;
  title: string;
  durationMin: number;
  done: boolean;
}

export interface MeetingNote {
  id: string;
  meeting_id: string;
  author_id: string;
  author?: User | null;
  note_type: 'Note' | 'Decision' | 'Blocker';
  content: string;
  created_at: string;
}

export interface RecordingAiSuggestions {
  engine?: string;
  suggested_notes?: { note_type: 'Note' | 'Decision' | 'Blocker'; content: string }[];
  suggested_tasks?: {
    description: string;
    priority: Priority;
    suggested_owner_id: string;
    suggested_owner_name: string;
    suggested_due_date: string;
  }[];
  generated_at?: string;
}

export interface MeetingRecording {
  id: string;
  meeting_id: string;
  recorded_by_id: string;
  recorded_by?: User | null;
  title: string;
  file_path: string;
  duration_sec: number;
  size_bytes: number;
  transcript?: string;
  ai_summary?: string;
  ai_suggestions?: RecordingAiSuggestions | null;
  created_at: string;
}

export interface MeetingAttendance {
  id: string;
  meeting_id: string;
  user_id: string;
  user?: User | null;
  joined_at: string;
  left_at: string | null;
  duration_sec: number;
}

export interface Meeting {
  id: string;
  layer: 1 | 2 | 3 | 4;
  title: string;
  department_id: string | null;
  department?: Department | null;
  cadence: string;
  recurrence?: 'None' | 'Weekly' | 'Twice Monthly' | 'Monthly';
  hod_only?: number | boolean;
  gm_hod_only?: number | boolean;
  meeting_mode?: 'online' | 'offline';
  location?: string;
  duration_minutes?: number | null;
  next_meeting_id?: string | null;
  scheduled_at: string;
  status: 'Scheduled' | 'In Progress' | 'Ended';
  agenda_published_at: string | null;
  published_on_time_24h?: boolean;
  agenda_items: AgendaItem[];
  host_id: string;
  host?: User | null;
  coordinator_id: string;
  coordinator?: User | null;
  participant_ids?: string[];
  participants?: User[];
  started_at: string | null;
  ended_at: string | null;
  summary: string | null;
  notes_count?: number;
  recordings_count?: number;
  attendance_count?: number;
  tasks_count?: number;
  open_tasks_count?: number;
  closed_tasks_count?: number;
  escalated_count?: number;
  live_participants_count?: number;
}

export interface KPIBundle {
  on_time_closure_rate: { value: number; target: number; unit: string; healthy: boolean; numerator: number; denominator: number };
  overdue_rate: { value: number; target: number; unit: string; healthy: boolean; numerator: number; denominator: number };
  avg_days_overdue: { value: number; target: number; unit: string; healthy: boolean };
  update_compliance: { value: number; target: number; unit: string; healthy: boolean; numerator: number; denominator: number };
  verification_turnaround: { value: number; target: number; unit: string; healthy: boolean; sample_size: number };
  counts: {
    total: number;
    open: number;
    overdue: number;
    blocked: number;
    pending_acceptance: number;
    pending_verification: number;
    due_next_14d: number;
    closed: number;
    cancelled: number;
  };
}

export interface NotificationEvent {
  id: string;
  event_type: string;
  escalation_level: number | null;
  action_id: string | null;
  meeting_id: string | null;
  recipients: string[];
  channel: string;
  subject: string;
  body: string;
  created_at: string;
}

export interface BootstrapData {
  needsSetup?: boolean;
  needsAuth?: boolean;
  googleClientId?: string;
  sso?: {
    microsoft_enabled: boolean;
    oidc_enabled: boolean;
    oidc_label: string;
  };
  currentUser: User;
  users: User[];
  departments: Department[];
  settings: OrgSettings;
  kpis: KPIBundle;
  myPersistentAlerts: ActionPoint[];
  pendingApprovalsCount: number;
}
