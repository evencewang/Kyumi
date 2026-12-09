export interface ActivityRow {
  id: string
  project_id: string
  user_id: string | null
  action: string
  entity_type: string
  entity_id: string | null
  metadata: Record<string, unknown>
  created_at: string
  user_name: string
  user_avatar_url: string | null
  project_name: string | null
}

export interface ActivityPage {
  items: ActivityRow[]
  next_cursor: string | null
}
