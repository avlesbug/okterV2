/** Typed API client for okterV2 FastAPI backend */

export interface User {
  id: number;
  email: string;
  display_name: string;
  is_admin: boolean;
}

export interface AuthStatus {
  needs_bootstrap: boolean;
  user: User | null;
}

export interface GarminStatus {
  status: 'disconnected' | 'pending_mfa' | 'connected' | 'error';
  garmin_display_name?: string | null;
  mfa_method?: string | null;
  last_error?: string | null;
  last_synced_at?: string | null;
}

export interface DashboardActivity {
  source: 'garmin' | 'local';
  id: number;
  name: string;
  sport_type: string;
  date: string;
  duration_sec?: number | null;
  distance_m?: number | null;
  calories?: number | null;
  average_hr?: number | null;
  total_reps?: number | null;
}

export interface CalendarItem {
  id: number | string;
  schedule_id?: number | null;
  source?: 'garmin' | 'okter';
  date: string;
  item_type: string;
  title: string;
  workout_id?: number | null;
  template_id?: number | null;
  sport_type: string;
  recurrence_type?: 'once' | 'weekly' | 'every_x_days' | 'monthly';
  recurrence_label?: string | null;
  url?: string | null;
}

export type RecurrenceType = 'once' | 'weekly' | 'every_x_days' | 'monthly';

export interface WorkoutSchedule {
  id: number;
  title: string;
  sport_type: string;
  garmin_workout_id?: number | null;
  template_id?: number | null;
  recurrence_type: RecurrenceType;
  recurrence_label: string;
  start_date: string;
  end_date?: string | null;
  weekdays?: number[] | null;
  interval_days?: number | null;
  day_of_month?: number | null;
  sync_to_garmin?: boolean;
  garmin_synced_count?: number;
  garmin_pushed_now?: number;
  active: boolean;
  next_occurrence?: string | null;
  garmin_warning?: string;
}

export interface PersonalGoal {
  id: number;
  goal_type: 'lifting_pr' | 'running_pr';
  title: string;
  garmin_category?: string | null;
  garmin_exercise_name?: string | null;
  target_weight_kg?: number | null;
  target_reps?: number | null;
  current_best_kg?: number | null;
  current_best_reps?: number | null;
  garmin_pr_type_id?: number | null;
  target_time_sec?: number | null;
  current_best_sec?: number | null;
  progress_pct: number;
  achieved: boolean;
  pr_date?: string | null;
  source?: string | null;
}

export interface GarminRunningPr {
  type_id: number;
  label: string;
  best_time_sec?: number | null;
  date?: string | null;
}

export interface DashboardData {
  year: number;
  garmin_connected: boolean;
  garmin_stale?: boolean;
  garmin_display_name?: string | null;
  garmin_error?: string | null;
  total_workouts: number;
  yearly_workout_goal?: number | null;
  garmin_total_workouts: number;
  app_completed_workouts: number;
  last_workout: DashboardActivity | null;
  next_workout: CalendarItem | null;
  upcoming_calendar: CalendarItem[];
  goals: PersonalGoal[];
  garmin_running_prs: GarminRunningPr[];
  active_session: {
    id: number;
    name: string;
    started_at: string;
    garmin_workout_id?: number | null;
  } | null;
}

export interface GarminWorkoutSummary {
  garmin_workout_id: number;
  name: string;
  description?: string | null;
  sport_type: string;
  updated_date?: string | null;
  training_plan_id?: number | null;
  source: 'garmin';
}

export interface TemplateExercise {
  set_type: 'warmup' | 'working' | 'cooldown' | 'rest';
  garmin_category: string;
  garmin_exercise_name: string;
  display_name: string;
  target_type?: 'reps' | 'time' | 'distance' | 'lap_button';
  target_duration_sec?: number | null;
  target_distance_m?: number | null;
  target_summary?: string | null;
  target_reps?: number | null;
  target_weight_kg?: number | null;
  rest_sec: number;
  notes?: string | null;
}

export interface TemplateBlock {
  type: 'repeat' | 'single';
  rounds: number;
  label?: string | null;
  exercises: TemplateExercise[];
}

export interface LocalTemplate {
  id: number;
  garmin_workout_id?: number | null;
  name: string;
  description?: string | null;
  sport_type: string;
  blocks: TemplateBlock[];
  source: 'local';
  updated_date: string;
}

export interface SessionSet {
  id?: number;
  block_index: number;
  block_label?: string | null;
  round_index: number;
  total_rounds: number;
  order_index: number;
  set_type: 'warmup' | 'working' | 'cooldown' | 'rest';
  garmin_category: string;
  garmin_exercise_name: string;
  display_name: string;
  target_type?: 'reps' | 'time' | 'distance' | 'lap_button';
  target_duration_sec?: number | null;
  target_distance_m?: number | null;
  target_summary?: string | null;
  target_reps?: number | null;
  actual_reps?: number | null;
  target_weight_kg?: number | null;
  actual_weight_kg?: number | null;
  progression_note?: string | null;
  duration_sec: number;
  rest_sec: number;
  completed: boolean;
  completed_at?: string | null;
}

export interface WorkoutSession {
  id: number;
  template_id?: number | null;
  garmin_workout_id?: number | null;
  scheduled_date?: string | null;
  sport_type?: string;
  name: string;
  notes?: string | null;
  started_at: string;
  finished_at?: string | null;
  duration_sec: number;
  status: 'in_progress' | 'completed' | 'abandoned';
  garmin_sync_status: 'not_synced' | 'pending' | 'synced' | 'failed';
  garmin_activity_id?: number | null;
  garmin_sync_error?: string | null;
  completed_set_count: number;
  total_set_count: number;
  total_reps: number;
  total_volume_kg: number;
  sets?: SessionSet[];
}

export type GarminStepKind = 'warmup' | 'interval' | 'recovery' | 'rest' | 'cooldown' | 'other';
export type GarminDurationType = 'lap_button' | 'time' | 'distance' | 'reps' | 'calories' | 'heart_rate';
export type GarminTargetType =
  | 'no_target'
  | 'pace'
  | 'speed'
  | 'hr_zone'
  | 'hr_custom'
  | 'cadence'
  | 'power_zone'
  | 'power_custom';

export interface GarminBuilderStep {
  kind: GarminStepKind;
  duration_type: GarminDurationType;
  duration_value?: number | null;
  duration_compare?: 'gt' | 'lt' | null;
  target_type: GarminTargetType;
  target_low?: number | null;
  target_high?: number | null;
  target_zone?: number | null;
  category?: string | null;
  exercise_name?: string | null;
  display_name?: string | null;
  weight_kg?: number | null;
  notes?: string | null;
}

export interface GarminBuilderBlock {
  kind: 'step' | 'repeat';
  iterations: number;
  skip_last_rest?: boolean;
  steps: GarminBuilderStep[];
}

export interface GarminWorkoutDraft {
  garmin_workout_id?: number | null;
  name: string;
  description?: string | null;
  sport_type: string;
  blocks: GarminBuilderBlock[];
}

export interface WorkoutDetail {
  id?: number;
  garmin_workout_id?: number | null;
  name: string;
  description?: string | null;
  sport_type: string;
  blocks: TemplateBlock[];
  preview_sets: SessionSet[];
  builder_draft?: GarminWorkoutDraft;
}

export interface ExerciseCatalogItem {
  category: string;
  exercise_name: string;
  display_name: string;
}

export interface Invite {
  id: number;
  code: string;
  note?: string | null;
  used_at?: string | null;
  expires_at?: string | null;
  created_at: string;
}

export interface WeightTier {
  max_weight_kg: number | null;
  increment_kg: number;
}

export interface ProgressionRule {
  id: number;
  garmin_category: string;
  garmin_exercise_name: string;
  display_name?: string;
  increment_kg: number;
  weight_tiers?: WeightTier[] | null;
  rep_increment_bodyweight: number;
  update_garmin_template: boolean;
}

export interface ProgressedExercise {
  garmin_category: string;
  garmin_exercise_name: string;
  display_name: string;
  sessions_count: number;
  latest_date: string;
  is_bodyweight: boolean;
  first_max_weight_kg: number;
  latest_max_weight_kg: number;
  weight_delta_kg: number;
  best_weight_kg: number;
  first_reps: number;
  latest_reps: number;
  reps_delta: number;
  best_reps: number;
  best_e1rm_kg: number;
}

export interface ExerciseChartPoint {
  session_id: number;
  session_name: string;
  date: string;
  max_weight_kg: number;
  reps_at_max_weight: number;
  max_reps: number;
  total_reps: number;
  total_sets: number;
  total_volume_kg: number;
  estimated_1rm_kg: number;
  sets: { weight_kg: number; reps: number; set_type: string }[];
}

export interface ExerciseChartData {
  garmin_category: string;
  garmin_exercise_name: string;
  display_name: string;
  is_bodyweight: boolean;
  summary: {
    sessions_count: number;
    best_weight_kg: number;
    best_reps: number;
    best_e1rm_kg: number;
    latest_weight_kg: number;
    latest_reps: number;
    weight_delta_kg: number;
    reps_delta: number;
    e1rm_delta_kg: number;
  };
  points: ExerciseChartPoint[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === 'string') msg = data.detail;
      else if (Array.isArray(data?.detail)) msg = data.detail.map((d: { msg?: string }) => d.msg).join(', ');
    } catch {
      // ignore json parse error
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  // Auth
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  register: (body: { email: string; password: string; display_name: string; invite_code?: string }) =>
    request<User>('/api/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  login: (body: { email: string; password: string }) =>
    request<User>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // Invites
  listInvites: () => request<Invite[]>('/api/invites'),
  createInvite: (note?: string) =>
    request<Invite>('/api/invites', { method: 'POST', body: JSON.stringify({ note }) }),
  deleteInvite: (id: number) => request<{ ok: boolean }>(`/api/invites/${id}`, { method: 'DELETE' }),

  // Garmin
  garminStatus: () => request<GarminStatus>('/api/garmin/status'),
  garminConnect: (email: string, password: string) =>
    request<GarminStatus>('/api/garmin/connect', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  garminMfa: (code: string) =>
    request<GarminStatus>('/api/garmin/mfa', { method: 'POST', body: JSON.stringify({ code }) }),
  garminDisconnect: () => request<{ ok: boolean }>('/api/garmin/disconnect', { method: 'POST' }),
  exerciseCatalog: () => request<ExerciseCatalogItem[]>('/api/garmin/exercises/catalog'),
  searchExercises: (q: string) =>
    request<ExerciseCatalogItem[]>(`/api/garmin/exercises?q=${encodeURIComponent(q)}&limit=30`),

  // Dashboard
  dashboard: (opts?: boolean | { refresh?: boolean; cachedOnly?: boolean }) => {
    const refresh = typeof opts === 'boolean' ? opts : Boolean(opts?.refresh);
    const cachedOnly = typeof opts === 'object' ? Boolean(opts?.cachedOnly) : false;
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', 'true');
    if (cachedOnly) params.set('cached_only', 'true');
    const qs = params.toString();
    return request<DashboardData>(qs ? `/api/dashboard?${qs}` : '/api/dashboard');
  },
  setYearlyGoal: (yearly_workout_goal: number | null) =>
    request<{ yearly_workout_goal: number | null }>('/api/dashboard/goal', {
      method: 'PUT',
      body: JSON.stringify({ yearly_workout_goal }),
    }),

  // Personal PR Goals
  listGoals: () => request<{ goals: PersonalGoal[]; garmin_running_prs: GarminRunningPr[] }>('/api/goals'),
  createGoal: (body: {
    goal_type: 'lifting_pr' | 'running_pr';
    title?: string;
    garmin_category?: string;
    garmin_exercise_name?: string;
    target_weight_kg?: number;
    target_reps?: number;
    garmin_pr_type_id?: number;
    target_time_sec?: number;
  }) => request<PersonalGoal>('/api/goals', { method: 'POST', body: JSON.stringify(body) }),
  updateGoal: (
    id: number,
    body: { title?: string; target_weight_kg?: number; target_reps?: number; target_time_sec?: number },
  ) => request<PersonalGoal>(`/api/goals/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  reorderGoals: (goalIds: number[]) =>
    request<{ ok: boolean }>('/api/goals/reorder', {
      method: 'PUT',
      body: JSON.stringify({ goal_ids: goalIds }),
    }),
  deleteGoal: (id: number) => request<{ ok: boolean }>(`/api/goals/${id}`, { method: 'DELETE' }),

  // Workouts & Calendar
  listWorkouts: (sport = 'all') =>
    request<{
      local_templates: LocalTemplate[];
      garmin_workouts: GarminWorkoutSummary[];
      garmin_error?: string | null;
    }>(`/api/workouts?sport=${encodeURIComponent(sport)}`),
  garminWorkoutDetail: (garminWorkoutId: number) =>
    request<WorkoutDetail>(`/api/workouts/garmin/${garminWorkoutId}`),
  garminWorkoutDraft: (garminWorkoutId: number) =>
    request<GarminWorkoutDraft>(`/api/workouts/garmin/${garminWorkoutId}/draft`),
  createGarminWorkout: (body: GarminWorkoutDraft) =>
    request<WorkoutDetail>('/api/workouts/garmin', { method: 'POST', body: JSON.stringify(body) }),
  updateGarminWorkout: (garminWorkoutId: number, body: GarminWorkoutDraft) =>
    request<WorkoutDetail>(`/api/workouts/garmin/${garminWorkoutId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteGarminWorkout: (garminWorkoutId: number) =>
    request<{ ok: boolean }>(`/api/workouts/garmin/${garminWorkoutId}`, { method: 'DELETE' }),
  localTemplateDetail: (templateId: number) =>
    request<WorkoutDetail>(`/api/workouts/local/${templateId}`),
  createTemplate: (body: {
    name: string;
    description?: string;
    sport_type?: string;
    blocks: TemplateBlock[];
  }) => request<LocalTemplate>('/api/workouts', { method: 'POST', body: JSON.stringify(body) }),
  deleteTemplate: (templateId: number) =>
    request<{ ok: boolean }>(`/api/workouts/local/${templateId}`, { method: 'DELETE' }),
  calendar: (year: number, month: number) =>
    request<{
      year: number;
      month: number;
      items: CalendarItem[];
      garmin_connected: boolean;
      garmin_error?: string | null;
    }>(`/api/workouts/calendar?year=${year}&month=${month}`),
  unscheduleGarminCalendarItem: (scheduledWorkoutId: number) =>
    request<{ ok: boolean; removed: number }>(`/api/workouts/calendar/garmin/${scheduledWorkoutId}`, {
      method: 'DELETE',
    }),

  // Sessions
  startSession: (body: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) => request<WorkoutSession>('/api/sessions/start', { method: 'POST', body: JSON.stringify(body) }),
  listSessions: () => request<WorkoutSession[]>('/api/sessions'),
  getSession: (id: number) => request<WorkoutSession>(`/api/sessions/${id}`),
  syncSessionSets: (id: number, body: { name?: string; notes?: string; sets: SessionSet[] }) =>
    request<WorkoutSession>(`/api/sessions/${id}/sets`, { method: 'PUT', body: JSON.stringify(body) }),
  finishSession: (
    id: number,
    body: {
      name?: string;
      notes?: string;
      sport_type?: string;
      sets?: SessionSet[];
      total_distance_km?: number;
      total_duration_sec?: number;
      sync_to_garmin?: boolean;
    },
  ) => request<WorkoutSession>(`/api/sessions/${id}/finish`, { method: 'POST', body: JSON.stringify(body) }),
  retrySyncSession: (id: number) =>
    request<WorkoutSession>(`/api/sessions/${id}/retry-sync`, { method: 'POST' }),
  deleteSession: (id: number) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),

  // Progression rules & charts
  getProgressionRules: () => request<ProgressionRule[]>('/api/progression/rules'),
  saveProgressionRule: (body: {
    garmin_category?: string;
    garmin_exercise_name?: string;
    increment_kg: number;
    weight_tiers?: WeightTier[] | null;
    rep_increment_bodyweight?: number;
    update_garmin_template?: boolean;
  }) => request<ProgressionRule>('/api/progression/rules', { method: 'PUT', body: JSON.stringify(body) }),
  deleteProgressionRule: (ruleId: number) =>
    request<{ ok: boolean }>(`/api/progression/rules/${ruleId}`, { method: 'DELETE' }),
  importGarminHistory: (limit = 40) =>
    request<{ imported_sessions: number; already_imported: number }>(
      `/api/progression/import-garmin?limit=${limit}`,
      { method: 'POST' },
    ),
  listProgressedExercises: () => request<ProgressedExercise[]>('/api/progression/exercises'),
  exerciseChart: (category: string, exerciseName: string) =>
    request<ExerciseChartData>(
      `/api/progression/exercises/chart?category=${encodeURIComponent(category)}&exercise_name=${encodeURIComponent(exerciseName)}`,
    ),

  // Schedules
  listSchedules: () => request<WorkoutSchedule[]>('/api/schedules'),
  createSchedule: (body: {
    title: string;
    sport_type?: string;
    garmin_workout_id?: number | null;
    template_id?: number | null;
    recurrence_type: RecurrenceType;
    start_date: string;
    end_date?: string | null;
    weekdays?: number[] | null;
    interval_days?: number | null;
    day_of_month?: number | null;
    sync_to_garmin?: boolean;
  }) => request<WorkoutSchedule>('/api/schedules', { method: 'POST', body: JSON.stringify(body) }),
  deleteSchedule: (scheduleId: number) =>
    request<{ ok: boolean; garmin_unscheduled?: number; warning?: string | null }>(`/api/schedules/${scheduleId}`, {
      method: 'DELETE',
    }),
  syncSchedulesToGarmin: () =>
    request<{ pushed_count: number; skipped?: boolean; warning?: string | null }>('/api/schedules/sync-garmin', {
      method: 'POST',
    }),
};
