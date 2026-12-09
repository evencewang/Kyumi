export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      annotations: {
        Row: {
          author_display_name: string | null
          created_at: string
          created_by: string | null
          draft_label: string | null
          file_version_id: string
          geometry: Json
          id: string
          org_id: string
          page_number: number
          severity: string | null
          shape: Database["public"]["Enums"]["annotation_shape"]
          thread_id: string
          updated_at: string
          visitor_id: string | null
          x_percent: number | null
          y_percent: number | null
        }
        Insert: {
          author_display_name?: string | null
          created_at?: string
          created_by?: string | null
          draft_label?: string | null
          file_version_id: string
          geometry?: Json
          id?: string
          org_id: string
          page_number?: number
          severity?: string | null
          shape?: Database["public"]["Enums"]["annotation_shape"]
          thread_id: string
          updated_at?: string
          visitor_id?: string | null
          x_percent?: number | null
          y_percent?: number | null
        }
        Update: {
          author_display_name?: string | null
          created_at?: string
          created_by?: string | null
          draft_label?: string | null
          file_version_id?: string
          geometry?: Json
          id?: string
          org_id?: string
          page_number?: number
          severity?: string | null
          shape?: Database["public"]["Enums"]["annotation_shape"]
          thread_id?: string
          updated_at?: string
          visitor_id?: string | null
          x_percent?: number | null
          y_percent?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "annotations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "annotations_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "annotations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "annotations_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "annotations_visitor_fkey"
            columns: ["org_id", "visitor_id"]
            isOneToOne: false
            referencedRelation: "share_link_visitors"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      assembly_revision_usages: {
        Row: {
          child_part_id: string
          child_release_kind: string | null
          child_release_node_id: string
          created_at: string
          local_transform: number[]
          occurrence_name: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind: string | null
          project_id: string
          quantity: number
          reference_designator: string | null
          release_node_id: string
          release_node_kind: string | null
          sort_order: number
          usage_id: string
          usage_row_version: number
        }
        Insert: {
          child_part_id: string
          child_release_kind?: string | null
          child_release_node_id: string
          created_at?: string
          local_transform: number[]
          occurrence_name?: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind?: string | null
          project_id: string
          quantity?: number
          reference_designator?: string | null
          release_node_id: string
          release_node_kind?: string | null
          sort_order: number
          usage_id: string
          usage_row_version: number
        }
        Update: {
          child_part_id?: string
          child_release_kind?: string | null
          child_release_node_id?: string
          created_at?: string
          local_transform?: number[]
          occurrence_name?: string | null
          org_id?: string
          parent_assembly_part_id?: string
          parent_kind?: string | null
          project_id?: string
          quantity?: number
          reference_designator?: string | null
          release_node_id?: string
          release_node_kind?: string | null
          sort_order?: number
          usage_id?: string
          usage_row_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "assembly_revision_usages_child_part_fkey"
            columns: ["org_id", "child_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "assembly_revision_usages_child_release_fkey"
            columns: [
              "child_release_node_id",
              "child_part_id",
              "child_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "assembly_revision_usages_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assembly_revision_usages_parent_is_assembly_fkey"
            columns: [
              "org_id",
              "parent_assembly_part_id",
              "project_id",
              "parent_kind",
            ]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "assembly_revision_usages_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "assembly_revision_usages_release_node_fkey"
            columns: [
              "release_node_id",
              "parent_assembly_part_id",
              "release_node_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "assembly_revision_usages_usage_fkey"
            columns: ["org_id", "usage_id", "project_id"]
            isOneToOne: false
            referencedRelation: "assembly_usages"
            referencedColumns: ["org_id", "id", "project_id"]
          },
        ]
      }
      assembly_structure_capture_usages: {
        Row: {
          child_part_id: string
          local_transform: number[]
          occurrence_name: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind: string | null
          project_id: string
          quantity: number
          reference_designator: string | null
          release_node_id: string
          sort_order: number
          usage_id: string
          usage_row_version: number
        }
        Insert: {
          child_part_id: string
          local_transform: number[]
          occurrence_name?: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind?: string | null
          project_id: string
          quantity: number
          reference_designator?: string | null
          release_node_id: string
          sort_order: number
          usage_id: string
          usage_row_version: number
        }
        Update: {
          child_part_id?: string
          local_transform?: number[]
          occurrence_name?: string | null
          org_id?: string
          parent_assembly_part_id?: string
          parent_kind?: string | null
          project_id?: string
          quantity?: number
          reference_designator?: string | null
          release_node_id?: string
          sort_order?: number
          usage_id?: string
          usage_row_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "assembly_structure_capture_us_org_id_child_part_id_project_fkey"
            columns: ["org_id", "child_part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "assembly_structure_capture_us_org_id_parent_assembly_part__fkey"
            columns: [
              "org_id",
              "parent_assembly_part_id",
              "project_id",
              "parent_kind",
            ]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "assembly_structure_capture_us_org_id_project_id_release_no_fkey"
            columns: ["org_id", "project_id", "release_node_id"]
            isOneToOne: false
            referencedRelation: "assembly_structure_captures"
            referencedColumns: ["org_id", "project_id", "release_node_id"]
          },
          {
            foreignKeyName: "assembly_structure_capture_usag_org_id_usage_id_project_id_fkey"
            columns: ["org_id", "usage_id", "project_id"]
            isOneToOne: false
            referencedRelation: "assembly_usages"
            referencedColumns: ["org_id", "id", "project_id"]
          },
        ]
      }
      assembly_structure_captures: {
        Row: {
          capture_reason: string
          capture_transaction: unknown
          captured_at: string
          org_id: string
          project_id: string
          release_kind: string | null
          release_node_id: string
          root_kind: string | null
          root_part_id: string
        }
        Insert: {
          capture_reason: string
          capture_transaction?: unknown
          captured_at?: string
          org_id: string
          project_id: string
          release_kind?: string | null
          release_node_id: string
          root_kind?: string | null
          root_part_id: string
        }
        Update: {
          capture_reason?: string
          capture_transaction?: unknown
          captured_at?: string
          org_id?: string
          project_id?: string
          release_kind?: string | null
          release_node_id?: string
          root_kind?: string | null
          root_part_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "assembly_structure_captures_org_id_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "assembly_structure_captures_org_id_root_part_id_project_id_fkey"
            columns: ["org_id", "root_part_id", "project_id", "root_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "assembly_structure_captures_release_node_id_root_part_id_r_fkey"
            columns: ["release_node_id", "root_part_id", "release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
        ]
      }
      assembly_usage_derivations: {
        Row: {
          cloned_usage_id: string
          created_at: string
          operation_id: string
          org_id: string
          project_id: string
          source_usage_id: string
        }
        Insert: {
          cloned_usage_id: string
          created_at?: string
          operation_id: string
          org_id: string
          project_id: string
          source_usage_id: string
        }
        Update: {
          cloned_usage_id?: string
          created_at?: string
          operation_id?: string
          org_id?: string
          project_id?: string
          source_usage_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "assembly_usage_derivations_cloned_usage_fkey"
            columns: ["org_id", "cloned_usage_id", "project_id"]
            isOneToOne: false
            referencedRelation: "assembly_usages"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "assembly_usage_derivations_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "make_independent_operations"
            referencedColumns: ["operation_id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "assembly_usage_derivations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assembly_usage_derivations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "assembly_usage_derivations_source_usage_fkey"
            columns: ["org_id", "source_usage_id", "project_id"]
            isOneToOne: false
            referencedRelation: "assembly_usages"
            referencedColumns: ["org_id", "id", "project_id"]
          },
        ]
      }
      assembly_usages: {
        Row: {
          child_part_id: string
          created_at: string
          created_by: string | null
          id: string
          local_transform: number[]
          occurrence_name: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind: string | null
          pinned_release_node_id: string | null
          project_id: string
          quantity: number
          reference_designator: string | null
          retired_at: string | null
          retired_by: string | null
          row_version: number
          sort_order: number
          updated_at: string
        }
        Insert: {
          child_part_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          local_transform?: number[]
          occurrence_name?: string | null
          org_id: string
          parent_assembly_part_id: string
          parent_kind?: string | null
          pinned_release_node_id?: string | null
          project_id: string
          quantity?: number
          reference_designator?: string | null
          retired_at?: string | null
          retired_by?: string | null
          row_version?: number
          sort_order?: number
          updated_at?: string
        }
        Update: {
          child_part_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          local_transform?: number[]
          occurrence_name?: string | null
          org_id?: string
          parent_assembly_part_id?: string
          parent_kind?: string | null
          pinned_release_node_id?: string | null
          project_id?: string
          quantity?: number
          reference_designator?: string | null
          retired_at?: string | null
          retired_by?: string | null
          row_version?: number
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "assembly_usages_child_same_project_fkey"
            columns: ["org_id", "child_part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "assembly_usages_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assembly_usages_parent_is_assembly_fkey"
            columns: [
              "org_id",
              "parent_assembly_part_id",
              "project_id",
              "parent_kind",
            ]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "assembly_usages_pinned_release_fkey"
            columns: ["pinned_release_node_id", "child_part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "assembly_usages_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      cad_annotations: {
        Row: {
          added_by: string | null
          created_at: string
          entity: Json | null
          file_version_id: string
          id: string
          kind: string
          org_id: string
          part_id: string
          record: Json
          semantic: Json | null
          standard: string
          topology_digest: string | null
          updated_at: string
          version: string
        }
        Insert: {
          added_by?: string | null
          created_at?: string
          entity?: Json | null
          file_version_id: string
          id: string
          kind: string
          org_id: string
          part_id: string
          record: Json
          semantic?: Json | null
          standard?: string
          topology_digest?: string | null
          updated_at?: string
          version?: string
        }
        Update: {
          added_by?: string | null
          created_at?: string
          entity?: Json | null
          file_version_id?: string
          id?: string
          kind?: string
          org_id?: string
          part_id?: string
          record?: Json
          semantic?: Json | null
          standard?: string
          topology_digest?: string | null
          updated_at?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "cad_annotations_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "cad_annotations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      cad_bundles: {
        Row: {
          attempt_count: number
          author_system: string | null
          available_at: string
          bundle_digest: string | null
          completed_at: string | null
          converter_version: string | null
          counts: Json | null
          created_at: string
          digest_inputs: Json | null
          display_bytes: number | null
          display_path: string | null
          error_code: string | null
          error_message: string | null
          file_version_id: string
          generation: string | null
          heartbeat_at: string | null
          id: string
          input_manifest: Json
          input_manifest_hash: string
          kernel: Json | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token: string | null
          operation_id: string
          org_id: string
          project_id: string
          requested_by_user_id: string | null
          retained_bytes: number | null
          retained_path: string | null
          revision: number
          source_storage_path: string
          source_units: string | null
          started_at: string | null
          status: string
          terminal_receipt: Json | null
          thumbnail_bytes: number | null
          thumbnail_path: string | null
          updated_at: string
          work_kind: string
        }
        Insert: {
          attempt_count?: number
          author_system?: string | null
          available_at?: string
          bundle_digest?: string | null
          completed_at?: string | null
          converter_version?: string | null
          counts?: Json | null
          created_at?: string
          digest_inputs?: Json | null
          display_bytes?: number | null
          display_path?: string | null
          error_code?: string | null
          error_message?: string | null
          file_version_id: string
          generation?: string | null
          heartbeat_at?: string | null
          id?: string
          input_manifest: Json
          input_manifest_hash: string
          kernel?: Json | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          operation_id: string
          org_id: string
          project_id: string
          requested_by_user_id?: string | null
          retained_bytes?: number | null
          retained_path?: string | null
          revision?: number
          source_storage_path: string
          source_units?: string | null
          started_at?: string | null
          status?: string
          terminal_receipt?: Json | null
          thumbnail_bytes?: number | null
          thumbnail_path?: string | null
          updated_at?: string
          work_kind?: string
        }
        Update: {
          attempt_count?: number
          author_system?: string | null
          available_at?: string
          bundle_digest?: string | null
          completed_at?: string | null
          converter_version?: string | null
          counts?: Json | null
          created_at?: string
          digest_inputs?: Json | null
          display_bytes?: number | null
          display_path?: string | null
          error_code?: string | null
          error_message?: string | null
          file_version_id?: string
          generation?: string | null
          heartbeat_at?: string | null
          id?: string
          input_manifest?: Json
          input_manifest_hash?: string
          kernel?: Json | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          operation_id?: string
          org_id?: string
          project_id?: string
          requested_by_user_id?: string | null
          retained_bytes?: number | null
          retained_path?: string | null
          revision?: number
          source_storage_path?: string
          source_units?: string | null
          started_at?: string | null
          status?: string
          terminal_receipt?: Json | null
          thumbnail_bytes?: number | null
          thumbnail_path?: string | null
          updated_at?: string
          work_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "cad_bundles_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "cad_bundles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cad_bundles_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      cad_kept_measurements: {
        Row: {
          bundle_id: string
          exact_digest: string | null
          file_version_id: string
          measurements: Json
          org_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          bundle_id: string
          exact_digest?: string | null
          file_version_id: string
          measurements?: Json
          org_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          bundle_id?: string
          exact_digest?: string | null
          file_version_id?: string
          measurements?: Json
          org_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cad_kept_measurements_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "cad_kept_measurements_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      cad_viewer_preferences: {
        Row: {
          org_id: string
          settings: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          org_id: string
          settings?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          org_id?: string
          settings?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cad_viewer_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      change_request_affected_files: {
        Row: {
          file_id: string
          org_id: string
          request_id: string
        }
        Insert: {
          file_id: string
          org_id: string
          request_id: string
        }
        Update: {
          file_id?: string
          org_id?: string
          request_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "change_request_affected_files_file_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "change_request_affected_files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_request_affected_files_request_fkey"
            columns: ["org_id", "request_id"]
            isOneToOne: false
            referencedRelation: "change_requests"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      change_request_approvers: {
        Row: {
          added_at: string
          added_by: string
          approved_at: string | null
          org_id: string
          request_id: string
          user_id: string
        }
        Insert: {
          added_at?: string
          added_by: string
          approved_at?: string | null
          org_id: string
          request_id: string
          user_id: string
        }
        Update: {
          added_at?: string
          added_by?: string
          approved_at?: string | null
          org_id?: string
          request_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "change_request_approvers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_request_approvers_request_fkey"
            columns: ["org_id", "request_id"]
            isOneToOne: false
            referencedRelation: "change_requests"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      change_request_links: {
        Row: {
          assembly_cr_kind: string | null
          assembly_cr_node_id: string
          assembly_part_id: string
          assembly_part_kind: string | null
          child_cr_kind: string | null
          child_cr_node_id: string | null
          child_part_id: string
          child_part_kind: string | null
          created_at: string
          org_id: string
        }
        Insert: {
          assembly_cr_kind?: string | null
          assembly_cr_node_id: string
          assembly_part_id: string
          assembly_part_kind?: string | null
          child_cr_kind?: string | null
          child_cr_node_id?: string | null
          child_part_id: string
          child_part_kind?: string | null
          created_at?: string
          org_id: string
        }
        Update: {
          assembly_cr_kind?: string | null
          assembly_cr_node_id?: string
          assembly_part_id?: string
          assembly_part_kind?: string | null
          child_cr_kind?: string | null
          child_cr_node_id?: string | null
          child_part_id?: string
          child_part_kind?: string | null
          created_at?: string
          org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "change_request_links_assembly_cr_fkey"
            columns: [
              "assembly_cr_node_id",
              "assembly_part_id",
              "assembly_cr_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "change_request_links_assembly_is_assembly_fkey"
            columns: ["org_id", "assembly_part_id", "assembly_part_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "change_request_links_child_cr_fkey"
            columns: ["child_cr_node_id", "child_part_id", "child_cr_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "change_request_links_child_is_leaf_fkey"
            columns: ["org_id", "child_part_id", "child_part_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "change_request_links_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      change_requests: {
        Row: {
          approved_at: string | null
          based_on_release_id: string | null
          based_on_release_kind: string | null
          change_id: string
          change_kind: string | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          filed_by: string
          id: string
          org_id: string
          part_id: string
          part_number: string | null
          problem: string
          project_id: string
          proposal: string
          rejected_at: string | null
          state: string
          submitted_at: string
          updated_at: string
          withdrawn_at: string | null
        }
        Insert: {
          approved_at?: string | null
          based_on_release_id?: string | null
          based_on_release_kind?: string | null
          change_id: string
          change_kind?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          filed_by: string
          id?: string
          org_id: string
          part_id: string
          part_number?: string | null
          problem: string
          project_id: string
          proposal: string
          rejected_at?: string | null
          state: string
          submitted_at: string
          updated_at?: string
          withdrawn_at?: string | null
        }
        Update: {
          approved_at?: string | null
          based_on_release_id?: string | null
          based_on_release_kind?: string | null
          change_id?: string
          change_kind?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          filed_by?: string
          id?: string
          org_id?: string
          part_id?: string
          part_number?: string | null
          problem?: string
          project_id?: string
          proposal?: string
          rejected_at?: string | null
          state?: string
          submitted_at?: string
          updated_at?: string
          withdrawn_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "change_requests_base_same_part_fkey"
            columns: ["based_on_release_id", "part_id", "based_on_release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "change_requests_change_org_fkey"
            columns: ["org_id", "change_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "change_requests_change_same_part_fkey"
            columns: ["change_id", "part_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "change_requests_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_requests_part_project_fkey"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "change_requests_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      checkin_files: {
        Row: {
          checkin_id: string
          file_version_id: string
          org_id: string
          role: string
        }
        Insert: {
          checkin_id: string
          file_version_id: string
          org_id: string
          role: string
        }
        Update: {
          checkin_id?: string
          file_version_id?: string
          org_id?: string
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkin_files_checkin_id_fkey"
            columns: ["org_id", "checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "checkin_files_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "checkin_files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      checkins: {
        Row: {
          checked_in_at: string
          checked_in_by: string
          composite_hash: string
          id: string
          node_id: string
          note: string
          org_id: string
          proposed_part_number: string | null
          revision_plan_id: string | null
          seq: number
          tags: string[]
        }
        Insert: {
          checked_in_at?: string
          checked_in_by: string
          composite_hash: string
          id?: string
          node_id: string
          note?: string
          org_id: string
          proposed_part_number?: string | null
          revision_plan_id?: string | null
          seq: number
          tags?: string[]
        }
        Update: {
          checked_in_at?: string
          checked_in_by?: string
          composite_hash?: string
          id?: string
          node_id?: string
          note?: string
          org_id?: string
          proposed_part_number?: string | null
          revision_plan_id?: string | null
          seq?: number
          tags?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "checkins_node_fkey"
            columns: ["org_id", "node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "checkins_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checkins_revision_plan_same_change_fkey"
            columns: ["org_id", "revision_plan_id", "node_id"]
            isOneToOne: false
            referencedRelation: "part_revision_plans"
            referencedColumns: ["org_id", "id", "change_id"]
          },
        ]
      }
      collaboration_command_receipts: {
        Row: {
          actor_user_id: string
          command_kind: string
          created_at: string
          operation_id: string
          org_id: string
          project_id: string | null
          quick_review_item_id: string | null
          request_hash: string
          result: Json
        }
        Insert: {
          actor_user_id: string
          command_kind: string
          created_at?: string
          operation_id: string
          org_id: string
          project_id?: string | null
          quick_review_item_id?: string | null
          request_hash: string
          result: Json
        }
        Update: {
          actor_user_id?: string
          command_kind?: string
          created_at?: string
          operation_id?: string
          org_id?: string
          project_id?: string | null
          quick_review_item_id?: string | null
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "collaboration_command_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collaboration_receipts_quick_review_item_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      deletion_operations: {
        Row: {
          actor_user_id: string
          created_at: string
          file_id: string | null
          idempotency_key: string
          operation_id: string
          org_id: string
          project_ids: string[]
          request_hash: string
          result: Json
          state: string
          target_kind: string
          updated_at: string
        }
        Insert: {
          actor_user_id: string
          created_at?: string
          file_id?: string | null
          idempotency_key: string
          operation_id: string
          org_id: string
          project_ids?: string[]
          request_hash: string
          result: Json
          state: string
          target_kind: string
          updated_at?: string
        }
        Update: {
          actor_user_id?: string
          created_at?: string
          file_id?: string | null
          idempotency_key?: string
          operation_id?: string
          org_id?: string
          project_ids?: string[]
          request_hash?: string
          result?: Json
          state?: string
          target_kind?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deletion_operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      dfm_thread_details: {
        Row: {
          category: Database["public"]["Enums"]["annotation_category"]
          created_at: string
          location_label: string
          org_id: string
          pin_number: number | null
          priority: Database["public"]["Enums"]["issue_priority"]
          tags: string[]
          thread_id: string
          updated_at: string
          workflow_status: Database["public"]["Enums"]["thread_status"]
        }
        Insert: {
          category?: Database["public"]["Enums"]["annotation_category"]
          created_at?: string
          location_label?: string
          org_id: string
          pin_number?: number | null
          priority?: Database["public"]["Enums"]["issue_priority"]
          tags?: string[]
          thread_id: string
          updated_at?: string
          workflow_status?: Database["public"]["Enums"]["thread_status"]
        }
        Update: {
          category?: Database["public"]["Enums"]["annotation_category"]
          created_at?: string
          location_label?: string
          org_id?: string
          pin_number?: number | null
          priority?: Database["public"]["Enums"]["issue_priority"]
          tags?: string[]
          thread_id?: string
          updated_at?: string
          workflow_status?: Database["public"]["Enums"]["thread_status"]
        }
        Relationships: [
          {
            foreignKeyName: "dfm_thread_details_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dfm_thread_details_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      dfm_thread_status_transition_receipts: {
        Row: {
          created_at: string
          created_by: string
          message_body: string
          message_id: string
          operation_id: string
          org_id: string
          status: Database["public"]["Enums"]["thread_status"]
          thread_id: string
        }
        Insert: {
          created_at?: string
          created_by: string
          message_body: string
          message_id: string
          operation_id: string
          org_id: string
          status: Database["public"]["Enums"]["thread_status"]
          thread_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          message_body?: string
          message_id?: string
          operation_id?: string
          org_id?: string
          status?: Database["public"]["Enums"]["thread_status"]
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dfm_thread_status_transition_receipts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dfm_thread_status_transition_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      documents: {
        Row: {
          category: Database["public"]["Enums"]["document_category"]
          created_at: string
          file_name: string
          file_version_id: string | null
          id: string
          org_id: string
          project_id: string
          revision: string | null
          status: Database["public"]["Enums"]["document_status"]
          storage_path: string | null
          upload_operation_id: string | null
          upload_request_hash: string | null
          uploaded_by: string | null
        }
        Insert: {
          category?: Database["public"]["Enums"]["document_category"]
          created_at?: string
          file_name: string
          file_version_id?: string | null
          id?: string
          org_id: string
          project_id: string
          revision?: string | null
          status?: Database["public"]["Enums"]["document_status"]
          storage_path?: string | null
          upload_operation_id?: string | null
          upload_request_hash?: string | null
          uploaded_by?: string | null
        }
        Update: {
          category?: Database["public"]["Enums"]["document_category"]
          created_at?: string
          file_name?: string
          file_version_id?: string | null
          id?: string
          org_id?: string
          project_id?: string
          revision?: string | null
          status?: Database["public"]["Enums"]["document_status"]
          storage_path?: string | null
          upload_operation_id?: string | null
          upload_request_hash?: string | null
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "documents_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "documents_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "documents_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "documents_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      domain_event_catalog: {
        Row: {
          created_at: string
          event_type: string
          event_version: number
          max_payload_bytes: number
          payload_keys: string[]
          required_permission: string | null
          scope_kind: string
        }
        Insert: {
          created_at?: string
          event_type: string
          event_version: number
          max_payload_bytes: number
          payload_keys: string[]
          required_permission?: string | null
          scope_kind: string
        }
        Update: {
          created_at?: string
          event_type?: string
          event_version?: number
          max_payload_bytes?: number
          payload_keys?: string[]
          required_permission?: string | null
          scope_kind?: string
        }
        Relationships: []
      }
      domain_event_outbox: {
        Row: {
          abandoned_at: string | null
          action_kind: string
          actor_kind: string
          actor_user_id: string | null
          aggregate_id: string
          aggregate_revision: number
          aggregate_type: string
          attempt_count: number
          audience_kind: string
          available_at: string
          claim_owner: string | null
          claim_token: string | null
          claimed_at: string | null
          committed_at: string
          dedupe_key: string
          dispatched_at: string | null
          event_fingerprint: string
          event_id: string
          event_type: string
          event_version: number
          expires_at: string
          last_error_code: string | null
          lease_expires_at: string | null
          occurred_at: string
          operation_id: string
          org_id: string
          organization_id: string | null
          payload: Json
          project_id: string | null
          scope_kind: string
          sequence: number
          subject_user_id: string | null
        }
        Insert: {
          abandoned_at?: string | null
          action_kind: string
          actor_kind: string
          actor_user_id?: string | null
          aggregate_id: string
          aggregate_revision: number
          aggregate_type: string
          attempt_count?: number
          audience_kind: string
          available_at?: string
          claim_owner?: string | null
          claim_token?: string | null
          claimed_at?: string | null
          committed_at?: string
          dedupe_key: string
          dispatched_at?: string | null
          event_fingerprint: string
          event_id?: string
          event_type: string
          event_version: number
          expires_at?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          occurred_at: string
          operation_id: string
          org_id: string
          organization_id?: string | null
          payload: Json
          project_id?: string | null
          scope_kind: string
          sequence?: never
          subject_user_id?: string | null
        }
        Update: {
          abandoned_at?: string | null
          action_kind?: string
          actor_kind?: string
          actor_user_id?: string | null
          aggregate_id?: string
          aggregate_revision?: number
          aggregate_type?: string
          attempt_count?: number
          audience_kind?: string
          available_at?: string
          claim_owner?: string | null
          claim_token?: string | null
          claimed_at?: string | null
          committed_at?: string
          dedupe_key?: string
          dispatched_at?: string | null
          event_fingerprint?: string
          event_id?: string
          event_type?: string
          event_version?: number
          expires_at?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          occurred_at?: string
          operation_id?: string
          org_id?: string
          organization_id?: string | null
          payload?: Json
          project_id?: string | null
          scope_kind?: string
          sequence?: never
          subject_user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "domain_event_outbox_event_type_fkey"
            columns: ["event_type"]
            isOneToOne: false
            referencedRelation: "domain_event_catalog"
            referencedColumns: ["event_type"]
          },
          {
            foreignKeyName: "domain_event_outbox_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      draft_files: {
        Row: {
          added_at: string
          added_by: string
          classification: string | null
          draft_id: string
          file_version_id: string
          id: string
          org_id: string
          replaced_line: string | null
          slot: string
        }
        Insert: {
          added_at?: string
          added_by: string
          classification?: string | null
          draft_id: string
          file_version_id: string
          id?: string
          org_id: string
          replaced_line?: string | null
          slot: string
        }
        Update: {
          added_at?: string
          added_by?: string
          classification?: string | null
          draft_id?: string
          file_version_id?: string
          id?: string
          org_id?: string
          replaced_line?: string | null
          slot?: string
        }
        Relationships: [
          {
            foreignKeyName: "draft_files_added_by_fkey"
            columns: ["added_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "draft_files_draft_fkey"
            columns: ["org_id", "draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "draft_files_file_version_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "draft_files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      drafts: {
        Row: {
          created_at: string
          created_by: string
          deleted_at: string | null
          deleted_by: string | null
          from_release_node_id: string
          id: string
          name: string | null
          note: string
          org_id: string
          part_id: string
          project_id: string
          state: string
          target_revision_number: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          deleted_at?: string | null
          deleted_by?: string | null
          from_release_node_id: string
          id?: string
          name?: string | null
          note?: string
          org_id: string
          part_id: string
          project_id: string
          state?: string
          target_revision_number?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          deleted_at?: string | null
          deleted_by?: string | null
          from_release_node_id?: string
          id?: string
          name?: string | null
          note?: string
          org_id?: string
          part_id?: string
          project_id?: string
          state?: string
          target_revision_number?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "drafts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "drafts_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "drafts_from_release_fkey"
            columns: ["from_release_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "drafts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "drafts_part_fkey"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "drafts_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      email_broadcast_deliveries: {
        Row: {
          attempt_count: number
          available_at: string
          broadcast_id: string
          finished_at: string | null
          last_error_code: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token: string | null
          status: string
          user_id: string
        }
        Insert: {
          attempt_count?: number
          available_at?: string
          broadcast_id: string
          finished_at?: string | null
          last_error_code?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          status?: string
          user_id: string
        }
        Update: {
          attempt_count?: number
          available_at?: string
          broadcast_id?: string
          finished_at?: string | null
          last_error_code?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_broadcast_deliveries_broadcast_id_fkey"
            columns: ["broadcast_id"]
            isOneToOne: false
            referencedRelation: "email_broadcasts"
            referencedColumns: ["id"]
          },
        ]
      }
      email_broadcasts: {
        Row: {
          campaign: string
          content_sha256: string
          created_at: string
          created_by: string | null
          html_body: string
          id: string
          subject: string
          text_body: string
          topic: string
        }
        Insert: {
          campaign: string
          content_sha256: string
          created_at?: string
          created_by?: string | null
          html_body: string
          id?: string
          subject: string
          text_body: string
          topic: string
        }
        Update: {
          campaign?: string
          content_sha256?: string
          created_at?: string
          created_by?: string | null
          html_body?: string
          id?: string
          subject?: string
          text_body?: string
          topic?: string
        }
        Relationships: []
      }
      email_subscriptions: {
        Row: {
          source: string
          subscribed: boolean
          topic: string
          updated_at: string
          user_id: string
        }
        Insert: {
          source: string
          subscribed: boolean
          topic: string
          updated_at?: string
          user_id: string
        }
        Update: {
          source?: string
          subscribed?: boolean
          topic?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      external_collaborator_audit_events: {
        Row: {
          actor_user_id: string | null
          created_at: string
          event_type: string
          grant_id: string | null
          id: string
          invitation_id: string | null
          metadata: Json
          org_id: string
          target_account_id: string | null
          target_email: string | null
        }
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          event_type: string
          grant_id?: string | null
          id?: string
          invitation_id?: string | null
          metadata?: Json
          org_id: string
          target_account_id?: string | null
          target_email?: string | null
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          event_type?: string
          grant_id?: string | null
          id?: string
          invitation_id?: string | null
          metadata?: Json
          org_id?: string
          target_account_id?: string | null
          target_email?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "external_collaborator_audit_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_audit_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_audit_events_target_account_id_fkey"
            columns: ["target_account_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_audit_grant_fkey"
            columns: ["org_id", "grant_id"]
            isOneToOne: false
            referencedRelation: "external_collaborator_grants"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_audit_invitation_fkey"
            columns: ["org_id", "invitation_id"]
            isOneToOne: false
            referencedRelation: "external_collaborator_invitations"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      external_collaborator_grant_scopes: {
        Row: {
          created_at: string
          file_id: string | null
          grant_id: string
          id: string
          org_id: string
          project_id: string
        }
        Insert: {
          created_at?: string
          file_id?: string | null
          grant_id: string
          id?: string
          org_id: string
          project_id: string
        }
        Update: {
          created_at?: string
          file_id?: string | null
          grant_id?: string
          id?: string
          org_id?: string
          project_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_collaborator_grant_scopes_file_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_grant_scopes_grant_fkey"
            columns: ["org_id", "grant_id"]
            isOneToOne: false
            referencedRelation: "external_collaborator_grants"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_grant_scopes_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_grant_scopes_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      external_collaborator_grants: {
        Row: {
          account_id: string
          created_at: string
          created_by: string | null
          expires_at: string | null
          id: string
          invitation_id: string
          org_id: string
          preset_key: string
          revoked_at: string | null
          status: string
          updated_at: string
          verified_email: string
        }
        Insert: {
          account_id: string
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          invitation_id: string
          org_id: string
          preset_key: string
          revoked_at?: string | null
          status?: string
          updated_at?: string
          verified_email: string
        }
        Update: {
          account_id?: string
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          invitation_id?: string
          org_id?: string
          preset_key?: string
          revoked_at?: string | null
          status?: string
          updated_at?: string
          verified_email?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_collaborator_grants_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_grants_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_grants_invitation_fkey"
            columns: ["org_id", "invitation_id"]
            isOneToOne: false
            referencedRelation: "external_collaborator_invitations"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_grants_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      external_collaborator_invitation_scopes: {
        Row: {
          created_at: string
          file_id: string | null
          id: string
          invitation_id: string
          org_id: string
          project_id: string
        }
        Insert: {
          created_at?: string
          file_id?: string | null
          id?: string
          invitation_id: string
          org_id: string
          project_id: string
        }
        Update: {
          created_at?: string
          file_id?: string | null
          id?: string
          invitation_id?: string
          org_id?: string
          project_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_collaborator_invitation_scopes_file_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_invitation_scopes_invitation_fkey"
            columns: ["org_id", "invitation_id"]
            isOneToOne: false
            referencedRelation: "external_collaborator_invitations"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "external_collaborator_invitation_scopes_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_invitation_scopes_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      external_collaborator_invitations: {
        Row: {
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          created_by: string
          expires_at: string
          id: string
          label: string | null
          normalized_email: string
          operation_id: string
          org_id: string
          preset_key: string
          revision: number
          revoked_at: string | null
          status: string
          token_digest: string
          updated_at: string
        }
        Insert: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          label?: string | null
          normalized_email: string
          operation_id: string
          org_id: string
          preset_key: string
          revision?: number
          revoked_at?: string | null
          status?: string
          token_digest: string
          updated_at?: string
        }
        Update: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          label?: string | null
          normalized_email?: string
          operation_id?: string
          org_id?: string
          preset_key?: string
          revision?: number
          revoked_at?: string | null
          status?: string
          token_digest?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_collaborator_invitations_claimed_by_fkey"
            columns: ["claimed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_invitations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_collaborator_invitations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      external_contacts: {
        Row: {
          avatar_color: string
          company: string
          created_at: string
          email: string
          id: string
          name: string
          org_id: string
          role: string
        }
        Insert: {
          avatar_color?: string
          company: string
          created_at?: string
          email: string
          id?: string
          name: string
          org_id: string
          role?: string
        }
        Update: {
          avatar_color?: string
          company?: string
          created_at?: string
          email?: string
          id?: string
          name?: string
          org_id?: string
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_contacts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      fai_characteristics: {
        Row: {
          annotation_id: string | null
          created_at: string
          drawing_zone: string | null
          feature_label: string
          id: string
          is_critical: boolean
          measurement_method: string | null
          nominal: number | null
          org_id: string
          report_id: string
          sequence: number
          tolerance_minus: number | null
          tolerance_plus: number | null
          unit: string
        }
        Insert: {
          annotation_id?: string | null
          created_at?: string
          drawing_zone?: string | null
          feature_label: string
          id?: string
          is_critical?: boolean
          measurement_method?: string | null
          nominal?: number | null
          org_id: string
          report_id: string
          sequence: number
          tolerance_minus?: number | null
          tolerance_plus?: number | null
          unit?: string
        }
        Update: {
          annotation_id?: string | null
          created_at?: string
          drawing_zone?: string | null
          feature_label?: string
          id?: string
          is_critical?: boolean
          measurement_method?: string | null
          nominal?: number | null
          org_id?: string
          report_id?: string
          sequence?: number
          tolerance_minus?: number | null
          tolerance_plus?: number | null
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "fai_characteristics_annotation_id_fkey"
            columns: ["org_id", "annotation_id"]
            isOneToOne: false
            referencedRelation: "annotations"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_characteristics_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_characteristics_report_id_fkey"
            columns: ["org_id", "report_id"]
            isOneToOne: false
            referencedRelation: "fai_reports"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      fai_measurements: {
        Row: {
          characteristic_id: string
          created_at: string
          deviation_note: string | null
          id: string
          is_pass: boolean | null
          measured_at: string | null
          measured_by: string | null
          measured_value: number | null
          org_id: string
          updated_at: string
        }
        Insert: {
          characteristic_id: string
          created_at?: string
          deviation_note?: string | null
          id?: string
          is_pass?: boolean | null
          measured_at?: string | null
          measured_by?: string | null
          measured_value?: number | null
          org_id: string
          updated_at?: string
        }
        Update: {
          characteristic_id?: string
          created_at?: string
          deviation_note?: string | null
          id?: string
          is_pass?: boolean | null
          measured_at?: string | null
          measured_by?: string | null
          measured_value?: number | null
          org_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fai_measurements_characteristic_id_fkey"
            columns: ["org_id", "characteristic_id"]
            isOneToOne: false
            referencedRelation: "fai_characteristics"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_measurements_measured_by_fkey"
            columns: ["measured_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_measurements_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      fai_operation_receipts: {
        Row: {
          actor_user_id: string
          canonical_route: string
          created_at: string
          idempotency_key: string
          method: string
          org_id: string
          project_id: string
          receipt_id: string
          report_id: string | null
          request_fingerprint: string
          response_payload: Json
        }
        Insert: {
          actor_user_id: string
          canonical_route: string
          created_at?: string
          idempotency_key: string
          method: string
          org_id: string
          project_id: string
          receipt_id?: string
          report_id?: string | null
          request_fingerprint: string
          response_payload: Json
        }
        Update: {
          actor_user_id?: string
          canonical_route?: string
          created_at?: string
          idempotency_key?: string
          method?: string
          org_id?: string
          project_id?: string
          receipt_id?: string
          report_id?: string | null
          request_fingerprint?: string
          response_payload?: Json
        }
        Relationships: [
          {
            foreignKeyName: "fai_operation_receipts_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_operation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_operation_receipts_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_operation_receipts_report_id_fkey"
            columns: ["org_id", "report_id"]
            isOneToOne: false
            referencedRelation: "fai_reports"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      fai_reports: {
        Row: {
          aggregate_version: number
          created_at: string
          created_by: string | null
          decided_at: string | null
          decided_by: string | null
          decision: Database["public"]["Enums"]["fai_decision"] | null
          external_contact_id: string | null
          file_version_id: string
          id: string
          milestone_id: string
          org_id: string
          project_id: string
          report_number: number
          status: Database["public"]["Enums"]["fai_status"]
          tool_version: string
          updated_at: string
        }
        Insert: {
          aggregate_version?: number
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decision?: Database["public"]["Enums"]["fai_decision"] | null
          external_contact_id?: string | null
          file_version_id: string
          id?: string
          milestone_id: string
          org_id: string
          project_id: string
          report_number: number
          status?: Database["public"]["Enums"]["fai_status"]
          tool_version?: string
          updated_at?: string
        }
        Update: {
          aggregate_version?: number
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decision?: Database["public"]["Enums"]["fai_decision"] | null
          external_contact_id?: string | null
          file_version_id?: string
          id?: string
          milestone_id?: string
          org_id?: string
          project_id?: string
          report_number?: number
          status?: Database["public"]["Enums"]["fai_status"]
          tool_version?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fai_reports_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_reports_decided_by_fkey"
            columns: ["decided_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_reports_external_contact_id_fkey"
            columns: ["org_id", "external_contact_id"]
            isOneToOne: false
            referencedRelation: "external_contacts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_reports_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_reports_milestone_id_fkey"
            columns: ["org_id", "milestone_id"]
            isOneToOne: false
            referencedRelation: "milestones"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "fai_reports_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fai_reports_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      file_upload_cleanup_work: {
        Row: {
          actor_user_id: string | null
          bucket_id: string
          completed_at: string | null
          created_at: string
          id: string
          org_id: string
          quick_review_item_id: string | null
          reservation_id: string | null
          storage_path: string
        }
        Insert: {
          actor_user_id?: string | null
          bucket_id: string
          completed_at?: string | null
          created_at?: string
          id?: string
          org_id: string
          quick_review_item_id?: string | null
          reservation_id?: string | null
          storage_path: string
        }
        Update: {
          actor_user_id?: string | null
          bucket_id?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          org_id?: string
          quick_review_item_id?: string | null
          reservation_id?: string | null
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "file_cleanup_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_upload_cleanup_work_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "file_upload_cleanup_work_reservation_id_fkey"
            columns: ["org_id", "reservation_id"]
            isOneToOne: false
            referencedRelation: "file_upload_reservations"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      file_upload_reservations: {
        Row: {
          actor_user_id: string
          cad_metadata_form: Json
          change_id: string | null
          change_summary: string | null
          checksum_sha256: string | null
          committed_bucket: string
          committed_path: string
          consumed_at: string | null
          consumed_by_checkin_id: string | null
          content_type: string
          created_at: string
          draft_file_id: string | null
          draft_id: string | null
          expires_at: string
          file_id: string | null
          file_name: string
          file_type: Database["public"]["Enums"]["file_type"]
          file_version_id: string | null
          finalized_at: string | null
          id: string
          object_metadata: Json
          operation_id: string
          org_id: string
          owner_kind: string
          part_id: string | null
          project_id: string | null
          quick_review_item_id: string | null
          replace_draft_file_id: string | null
          request_hash: string
          reservation_version: number
          result: Json | null
          revision_plan_id: string | null
          size_bytes: number
          staging_bucket: string
          staging_path: string
          state: string
          updated_at: string
          version_number: number | null
        }
        Insert: {
          actor_user_id: string
          cad_metadata_form?: Json
          change_id?: string | null
          change_summary?: string | null
          checksum_sha256?: string | null
          committed_bucket: string
          committed_path: string
          consumed_at?: string | null
          consumed_by_checkin_id?: string | null
          content_type: string
          created_at?: string
          draft_file_id?: string | null
          draft_id?: string | null
          expires_at?: string
          file_id?: string | null
          file_name: string
          file_type: Database["public"]["Enums"]["file_type"]
          file_version_id?: string | null
          finalized_at?: string | null
          id?: string
          object_metadata?: Json
          operation_id: string
          org_id: string
          owner_kind: string
          part_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          replace_draft_file_id?: string | null
          request_hash: string
          reservation_version?: number
          result?: Json | null
          revision_plan_id?: string | null
          size_bytes: number
          staging_bucket: string
          staging_path: string
          state?: string
          updated_at?: string
          version_number?: number | null
        }
        Update: {
          actor_user_id?: string
          cad_metadata_form?: Json
          change_id?: string | null
          change_summary?: string | null
          checksum_sha256?: string | null
          committed_bucket?: string
          committed_path?: string
          consumed_at?: string | null
          consumed_by_checkin_id?: string | null
          content_type?: string
          created_at?: string
          draft_file_id?: string | null
          draft_id?: string | null
          expires_at?: string
          file_id?: string | null
          file_name?: string
          file_type?: Database["public"]["Enums"]["file_type"]
          file_version_id?: string | null
          finalized_at?: string | null
          id?: string
          object_metadata?: Json
          operation_id?: string
          org_id?: string
          owner_kind?: string
          part_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          replace_draft_file_id?: string | null
          request_hash?: string
          reservation_version?: number
          result?: Json | null
          revision_plan_id?: string | null
          size_bytes?: number
          staging_bucket?: string
          staging_path?: string
          state?: string
          updated_at?: string
          version_number?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "file_upload_reservations_consumed_checkin_fkey"
            columns: ["org_id", "consumed_by_checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_upload_reservations_consumed_fileset_fkey"
            columns: ["consumed_by_checkin_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "checkin_files"
            referencedColumns: ["checkin_id", "file_version_id"]
          },
          {
            foreignKeyName: "file_upload_reservations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "file_upload_reservations_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_upload_reservations_revision_plan_fkey"
            columns: [
              "org_id",
              "revision_plan_id",
              "project_id",
              "part_id",
              "change_id",
            ]
            isOneToOne: false
            referencedRelation: "part_revision_plans"
            referencedColumns: [
              "org_id",
              "id",
              "project_id",
              "part_id",
              "change_id",
            ]
          },
        ]
      }
      file_version_orientations: {
        Row: {
          file_version_id: string
          front: string
          org_id: string
          set_at: string
          set_by: string | null
          up: string
        }
        Insert: {
          file_version_id: string
          front: string
          org_id: string
          set_at?: string
          set_by?: string | null
          up: string
        }
        Update: {
          file_version_id?: string
          front?: string
          org_id?: string
          set_at?: string
          set_by?: string | null
          up?: string
        }
        Relationships: [
          {
            foreignKeyName: "file_version_orientations_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: true
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_version_orientations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      file_version_viewer_preferences: {
        Row: {
          created_at: string
          file_version_id: string
          org_id: string
          updated_at: string
          user_id: string
          viewer_prefs: Json
        }
        Insert: {
          created_at?: string
          file_version_id: string
          org_id: string
          updated_at?: string
          user_id: string
          viewer_prefs?: Json
        }
        Update: {
          created_at?: string
          file_version_id?: string
          org_id?: string
          updated_at?: string
          user_id?: string
          viewer_prefs?: Json
        }
        Relationships: [
          {
            foreignKeyName: "file_version_viewer_preferences_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_version_viewer_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      file_versions: {
        Row: {
          cad_metadata_form: Json
          change_summary: string | null
          content_hash: string | null
          created_at: string
          file_id: string
          file_size_bytes: number
          id: string
          metadata: Json
          mime_type: string
          org_id: string
          storage_path: string
          uploaded_by: string | null
          version_number: number
          viewer_prefs: Json | null
        }
        Insert: {
          cad_metadata_form?: Json
          change_summary?: string | null
          content_hash?: string | null
          created_at?: string
          file_id: string
          file_size_bytes?: number
          id?: string
          metadata?: Json
          mime_type?: string
          org_id: string
          storage_path: string
          uploaded_by?: string | null
          version_number?: number
          viewer_prefs?: Json | null
        }
        Update: {
          cad_metadata_form?: Json
          change_summary?: string | null
          content_hash?: string | null
          created_at?: string
          file_id?: string
          file_size_bytes?: number
          id?: string
          metadata?: Json
          mime_type?: string
          org_id?: string
          storage_path?: string
          uploaded_by?: string | null
          version_number?: number
          viewer_prefs?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "file_versions_file_id_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "file_versions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "file_versions_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      files: {
        Row: {
          created_at: string
          created_by: string | null
          current_version_id: string | null
          deleted_at: string | null
          deleted_by: string | null
          file_type: Database["public"]["Enums"]["file_type"]
          id: string
          name: string
          org_id: string
          project_id: string | null
          quick_review_item_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          current_version_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          file_type?: Database["public"]["Enums"]["file_type"]
          id?: string
          name: string
          org_id: string
          project_id?: string | null
          quick_review_item_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          current_version_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          file_type?: Database["public"]["Enums"]["file_type"]
          id?: string
          name?: string
          org_id?: string
          project_id?: string | null
          quick_review_item_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "files_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "files_current_version_fk"
            columns: ["org_id", "current_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "files_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "files_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "files_quick_review_item_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      inbox_items: {
        Row: {
          actor_user_id: string | null
          created_at: string
          id: string
          kind: string
          mention_id: string | null
          message_id: string | null
          operation_id: string
          org_id: string
          project_id: string
          read_at: string | null
          thread_id: string
          topic: string
          user_id: string
        }
        Insert: {
          actor_user_id?: string | null
          created_at?: string
          id?: string
          kind: string
          mention_id?: string | null
          message_id?: string | null
          operation_id: string
          org_id: string
          project_id: string
          read_at?: string | null
          thread_id: string
          topic: string
          user_id: string
        }
        Update: {
          actor_user_id?: string | null
          created_at?: string
          id?: string
          kind?: string
          mention_id?: string | null
          message_id?: string | null
          operation_id?: string
          org_id?: string
          project_id?: string
          read_at?: string | null
          thread_id?: string
          topic?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inbox_items_member_fkey"
            columns: ["org_id", "user_id"]
            isOneToOne: false
            referencedRelation: "org_members"
            referencedColumns: ["org_id", "user_id"]
          },
          {
            foreignKeyName: "inbox_items_mention_fkey"
            columns: ["org_id", "mention_id"]
            isOneToOne: false
            referencedRelation: "thread_mentions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "inbox_items_message_fkey"
            columns: ["org_id", "thread_id", "message_id"]
            isOneToOne: false
            referencedRelation: "thread_messages"
            referencedColumns: ["org_id", "thread_id", "id"]
          },
          {
            foreignKeyName: "inbox_items_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inbox_items_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "inbox_items_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      issue_followers: {
        Row: {
          created_at: string
          following: boolean
          org_id: string
          source: string
          thread_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          following: boolean
          org_id: string
          source: string
          thread_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          following?: boolean
          org_id?: string
          source?: string
          thread_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "issue_followers_member_fkey"
            columns: ["org_id", "user_id"]
            isOneToOne: false
            referencedRelation: "org_members"
            referencedColumns: ["org_id", "user_id"]
          },
          {
            foreignKeyName: "issue_followers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_followers_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      issue_upload_operations: {
        Row: {
          actor_id: string
          command_kind: string
          completed: boolean
          created_at: string
          file_id: string | null
          id: string
          operation_id: string
          org_id: string
          request_hash: string
          stage_id: string
        }
        Insert: {
          actor_id: string
          command_kind: string
          completed?: boolean
          created_at?: string
          file_id?: string | null
          id: string
          operation_id: string
          org_id: string
          request_hash: string
          stage_id: string
        }
        Update: {
          actor_id?: string
          command_kind?: string
          completed?: boolean
          created_at?: string
          file_id?: string | null
          id?: string
          operation_id?: string
          org_id?: string
          request_hash?: string
          stage_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "issue_upload_operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_upload_operations_org_id_stage_id_fkey"
            columns: ["org_id", "stage_id"]
            isOneToOne: false
            referencedRelation: "issue_upload_stages"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      issue_upload_stage_files: {
        Row: {
          actor_id: string
          adoption_operation_id: string | null
          allocation_gateway_origin: string
          allocation_generation_id: string
          attachment_id: string | null
          checksum_sha256: string
          content_type: string
          created_at: string
          file_name: string
          id: string
          ingress_key: string
          org_id: string
          project_id: string
          ready_at: string | null
          size_bytes: number
          stage_id: string
          state: string
          verified_attempt_id: string | null
          verified_key: string | null
          verified_sha256: string | null
        }
        Insert: {
          actor_id: string
          adoption_operation_id?: string | null
          allocation_gateway_origin: string
          allocation_generation_id: string
          attachment_id?: string | null
          checksum_sha256: string
          content_type: string
          created_at?: string
          file_name: string
          id: string
          ingress_key: string
          org_id: string
          project_id: string
          ready_at?: string | null
          size_bytes: number
          stage_id: string
          state?: string
          verified_attempt_id?: string | null
          verified_key?: string | null
          verified_sha256?: string | null
        }
        Update: {
          actor_id?: string
          adoption_operation_id?: string | null
          allocation_gateway_origin?: string
          allocation_generation_id?: string
          attachment_id?: string | null
          checksum_sha256?: string
          content_type?: string
          created_at?: string
          file_name?: string
          id?: string
          ingress_key?: string
          org_id?: string
          project_id?: string
          ready_at?: string | null
          size_bytes?: number
          stage_id?: string
          state?: string
          verified_attempt_id?: string | null
          verified_key?: string | null
          verified_sha256?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "issue_upload_stage_files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_upload_stage_files_org_id_stage_id_fkey"
            columns: ["org_id", "stage_id"]
            isOneToOne: false
            referencedRelation: "issue_upload_stages"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      issue_upload_stages: {
        Row: {
          actor_id: string
          composer_id: string
          created_at: string
          expires_at: string
          id: string
          org_id: string
          project_id: string
          publish_operation_id: string | null
          release_node_id: string
          state: string
          target: Json
          thread_id: string | null
        }
        Insert: {
          actor_id: string
          composer_id: string
          created_at?: string
          expires_at: string
          id: string
          org_id: string
          project_id: string
          publish_operation_id?: string | null
          release_node_id: string
          state?: string
          target: Json
          thread_id?: string | null
        }
        Update: {
          actor_id?: string
          composer_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          org_id?: string
          project_id?: string
          publish_operation_id?: string | null
          release_node_id?: string
          state?: string
          target?: Json
          thread_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "issue_upload_stages_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      make_independent_object_copies: {
        Row: {
          attempt_count: number
          cleanup_completed_at: string | null
          created_at: string
          destination_bucket: string
          destination_file_id: string
          destination_file_version_id: string
          destination_path: string
          expected_mime_type: string
          expected_sha256: string
          expected_size_bytes: number
          file_type: Database["public"]["Enums"]["file_type"]
          last_error_code: string | null
          member_role: string
          object_metadata: Json
          operation_id: string
          org_id: string
          position: number
          project_id: string
          source_bucket: string
          source_file_id: string
          source_file_version_id: string
          source_path: string
          state: string
          updated_at: string
          verified_at: string | null
        }
        Insert: {
          attempt_count?: number
          cleanup_completed_at?: string | null
          created_at?: string
          destination_bucket: string
          destination_file_id: string
          destination_file_version_id: string
          destination_path: string
          expected_mime_type: string
          expected_sha256: string
          expected_size_bytes: number
          file_type: Database["public"]["Enums"]["file_type"]
          last_error_code?: string | null
          member_role: string
          object_metadata?: Json
          operation_id: string
          org_id: string
          position: number
          project_id: string
          source_bucket: string
          source_file_id: string
          source_file_version_id: string
          source_path: string
          state?: string
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          attempt_count?: number
          cleanup_completed_at?: string | null
          created_at?: string
          destination_bucket?: string
          destination_file_id?: string
          destination_file_version_id?: string
          destination_path?: string
          expected_mime_type?: string
          expected_sha256?: string
          expected_size_bytes?: number
          file_type?: Database["public"]["Enums"]["file_type"]
          last_error_code?: string | null
          member_role?: string
          object_metadata?: Json
          operation_id?: string
          org_id?: string
          position?: number
          project_id?: string
          source_bucket?: string
          source_file_id?: string
          source_file_version_id?: string
          source_path?: string
          state?: string
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "make_independent_object_copies_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "make_independent_operations"
            referencedColumns: ["operation_id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "make_independent_object_copies_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "make_independent_object_copies_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "make_independent_object_copies_source_file_fkey"
            columns: ["org_id", "source_file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "make_independent_object_copies_source_version_fkey"
            columns: ["org_id", "source_file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      make_independent_operations: {
        Row: {
          cleanup_completed_at: string | null
          created_at: string
          last_error_code: string | null
          operation_id: string
          operation_kind: string | null
          org_id: string
          phase: string
          plan: Json
          plan_fingerprint: string
          prepared_at: string | null
          project_id: string
          retry_count: number
          terminal_at: string | null
          updated_at: string
        }
        Insert: {
          cleanup_completed_at?: string | null
          created_at?: string
          last_error_code?: string | null
          operation_id: string
          operation_kind?: string | null
          org_id: string
          phase?: string
          plan: Json
          plan_fingerprint: string
          prepared_at?: string | null
          project_id: string
          retry_count?: number
          terminal_at?: string | null
          updated_at?: string
        }
        Update: {
          cleanup_completed_at?: string | null
          created_at?: string
          last_error_code?: string | null
          operation_id?: string
          operation_kind?: string | null
          org_id?: string
          phase?: string
          plan?: Json
          plan_fingerprint?: string
          prepared_at?: string | null
          project_id?: string
          retry_count?: number
          terminal_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "make_independent_operations_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id", "operation_kind"]
            isOneToOne: false
            referencedRelation: "product_structure_operations"
            referencedColumns: ["id", "org_id", "project_id", "command_kind"]
          },
          {
            foreignKeyName: "make_independent_operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "make_independent_operations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      milestone_checks: {
        Row: {
          completed: boolean
          id: string
          label: string
          org_id: string
          sub_milestone_id: string
        }
        Insert: {
          completed?: boolean
          id?: string
          label: string
          org_id: string
          sub_milestone_id: string
        }
        Update: {
          completed?: boolean
          id?: string
          label?: string
          org_id?: string
          sub_milestone_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "milestone_checks_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "milestone_checks_sub_milestone_id_fkey"
            columns: ["org_id", "sub_milestone_id"]
            isOneToOne: false
            referencedRelation: "sub_milestones"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      milestones: {
        Row: {
          code: Database["public"]["Enums"]["milestone_code"]
          id: string
          label: string
          org_id: string
          project_id: string
          sort_order: number
          status: Database["public"]["Enums"]["milestone_status"]
        }
        Insert: {
          code: Database["public"]["Enums"]["milestone_code"]
          id?: string
          label: string
          org_id: string
          project_id: string
          sort_order?: number
          status?: Database["public"]["Enums"]["milestone_status"]
        }
        Update: {
          code?: Database["public"]["Enums"]["milestone_code"]
          id?: string
          label?: string
          org_id?: string
          project_id?: string
          sort_order?: number
          status?: Database["public"]["Enums"]["milestone_status"]
        }
        Relationships: [
          {
            foreignKeyName: "milestones_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "milestones_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      mnt_child_count_preferences: {
        Row: {
          children_per_parent: number
          org_id: string
          user_id: string
        }
        Insert: {
          children_per_parent?: number
          org_id: string
          user_id: string
        }
        Update: {
          children_per_parent?: number
          org_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mnt_child_count_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      mnt_child_orders: {
        Row: {
          org_id: string
          parent_part_id: string
          project_id: string
          updated_at: string
          updated_by: string | null
          usage_ids: string[]
        }
        Insert: {
          org_id: string
          parent_part_id: string
          project_id: string
          updated_at?: string
          updated_by?: string | null
          usage_ids: string[]
        }
        Update: {
          org_id?: string
          parent_part_id?: string
          project_id?: string
          updated_at?: string
          updated_by?: string | null
          usage_ids?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "mnt_child_orders_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mnt_child_orders_parent_part_id_fkey"
            columns: ["org_id", "parent_part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "mnt_child_orders_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      model_structure_extractions: {
        Row: {
          attempt_count: number
          available_at: string
          completed_at: string | null
          counts: Json | null
          created_at: string
          error_code: string | null
          error_message: string | null
          file_version_id: string
          generation: string | null
          has_model_structure: boolean | null
          heartbeat_at: string | null
          id: string
          input_manifest: Json
          input_manifest_hash: string
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token: string | null
          manifest_checksum: string | null
          manifest_path: string | null
          operation_id: string | null
          org_id: string
          project_id: string | null
          quick_review_item_id: string | null
          reason: string | null
          requested_by_user_id: string | null
          revision: number
          schema: string | null
          source_storage_path: string | null
          started_at: string | null
          status: string
          terminal_receipt: Json | null
          updated_at: string
        }
        Insert: {
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          counts?: Json | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_version_id: string
          generation?: string | null
          has_model_structure?: boolean | null
          heartbeat_at?: string | null
          id?: string
          input_manifest: Json
          input_manifest_hash: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          manifest_checksum?: string | null
          manifest_path?: string | null
          operation_id?: string | null
          org_id: string
          project_id?: string | null
          quick_review_item_id?: string | null
          reason?: string | null
          requested_by_user_id?: string | null
          revision?: number
          schema?: string | null
          source_storage_path?: string | null
          started_at?: string | null
          status?: string
          terminal_receipt?: Json | null
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          counts?: Json | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_version_id?: string
          generation?: string | null
          has_model_structure?: boolean | null
          heartbeat_at?: string | null
          id?: string
          input_manifest?: Json
          input_manifest_hash?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          manifest_checksum?: string | null
          manifest_path?: string | null
          operation_id?: string | null
          org_id?: string
          project_id?: string | null
          quick_review_item_id?: string | null
          reason?: string | null
          requested_by_user_id?: string | null
          revision?: number
          schema?: string | null
          source_storage_path?: string | null
          started_at?: string | null
          status?: string
          terminal_receipt?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "model_structure_extractions_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "model_structure_extractions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "model_structure_extractions_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "model_structure_extractions_org_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      node_snapshot_share_files: {
        Row: {
          file_id: string
          file_name: string
          file_type: string
          file_version_id: string
          mime_type: string
          ordinal: number
          org_id: string
          part_id: string | null
          release_node_id: string | null
          role: string
          share_link_id: string
          source_storage_path: string
          version_number: number
        }
        Insert: {
          file_id: string
          file_name: string
          file_type: string
          file_version_id: string
          mime_type: string
          ordinal: number
          org_id: string
          part_id?: string | null
          release_node_id?: string | null
          role: string
          share_link_id: string
          source_storage_path: string
          version_number: number
        }
        Update: {
          file_id?: string
          file_name?: string
          file_type?: string
          file_version_id?: string
          mime_type?: string
          ordinal?: number
          org_id?: string
          part_id?: string | null
          release_node_id?: string | null
          role?: string
          share_link_id?: string
          source_storage_path?: string
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "node_snapshot_share_files_link_fk"
            columns: ["org_id", "share_link_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_files_org_fk"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "node_snapshot_share_files_part_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_files_release_node_fkey"
            columns: ["release_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
        ]
      }
      node_snapshot_share_links: {
        Row: {
          access_mode: string
          allow_download: boolean
          audience: string
          checked_in_at: string | null
          checkin_id: string | null
          checkin_note: string | null
          checkin_owner_node_id: string | null
          checkin_seq: number | null
          checkin_tags: string[]
          created_at: string
          created_by: string
          draft_id: string | null
          expires_at: string
          generation: number
          id: string
          label: string | null
          node_id: string
          node_kind: string
          node_label: string
          node_state: string | null
          org_id: string
          origin_occurrence_path: string[]
          part_id: string
          part_name: string
          project_id: string
          project_name: string
          recipient_grants: Json
          revision: number
          revoked_at: string | null
          revoked_by: string | null
          role: string
          snapshot_payload: Json | null
          subject_kind: string
        }
        Insert: {
          access_mode?: string
          allow_download?: boolean
          audience?: string
          checked_in_at?: string | null
          checkin_id?: string | null
          checkin_note?: string | null
          checkin_owner_node_id?: string | null
          checkin_seq?: number | null
          checkin_tags?: string[]
          created_at?: string
          created_by: string
          draft_id?: string | null
          expires_at: string
          generation?: number
          id?: string
          label?: string | null
          node_id: string
          node_kind: string
          node_label: string
          node_state?: string | null
          org_id: string
          origin_occurrence_path?: string[]
          part_id: string
          part_name: string
          project_id: string
          project_name: string
          recipient_grants?: Json
          revision?: number
          revoked_at?: string | null
          revoked_by?: string | null
          role?: string
          snapshot_payload?: Json | null
          subject_kind?: string
        }
        Update: {
          access_mode?: string
          allow_download?: boolean
          audience?: string
          checked_in_at?: string | null
          checkin_id?: string | null
          checkin_note?: string | null
          checkin_owner_node_id?: string | null
          checkin_seq?: number | null
          checkin_tags?: string[]
          created_at?: string
          created_by?: string
          draft_id?: string | null
          expires_at?: string
          generation?: number
          id?: string
          label?: string | null
          node_id?: string
          node_kind?: string
          node_label?: string
          node_state?: string | null
          org_id?: string
          origin_occurrence_path?: string[]
          part_id?: string
          part_name?: string
          project_id?: string
          project_name?: string
          recipient_grants?: Json
          revision?: number
          revoked_at?: string | null
          revoked_by?: string | null
          role?: string
          snapshot_payload?: Json | null
          subject_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "node_snapshot_share_links_checkin_fk"
            columns: ["org_id", "checkin_id", "checkin_owner_node_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id", "node_id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_creator_fk"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_draft_fkey"
            columns: ["org_id", "draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_node_fk"
            columns: ["org_id", "node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_node_part_fk"
            columns: ["node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_org_fk"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_part_fk"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_project_fk"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_links_revoker_fk"
            columns: ["revoked_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      node_snapshot_share_nodes: {
        Row: {
          depth: number
          draft_id: string | null
          id: string
          occurrence_id: string
          occurrence_path: string[]
          org_id: string
          parent_occurrence_id: string | null
          parent_part_id: string | null
          part_id: string
          release_node_id: string
          share_link_id: string
        }
        Insert: {
          depth: number
          draft_id?: string | null
          id?: string
          occurrence_id?: string
          occurrence_path?: string[]
          org_id: string
          parent_occurrence_id?: string | null
          parent_part_id?: string | null
          part_id: string
          release_node_id: string
          share_link_id: string
        }
        Update: {
          depth?: number
          draft_id?: string | null
          id?: string
          occurrence_id?: string
          occurrence_path?: string[]
          org_id?: string
          parent_occurrence_id?: string | null
          parent_part_id?: string | null
          part_id?: string
          release_node_id?: string
          share_link_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "node_snapshot_share_nodes_draft_fkey"
            columns: ["org_id", "draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_nodes_link_fkey"
            columns: ["org_id", "share_link_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_nodes_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "node_snapshot_share_nodes_parent_part_fkey"
            columns: ["org_id", "parent_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_nodes_part_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "node_snapshot_share_nodes_release_node_fkey"
            columns: ["release_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "share_nodes_parent_occurrence_fkey"
            columns: ["org_id", "share_link_id", "parent_occurrence_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_nodes"
            referencedColumns: ["org_id", "share_link_id", "occurrence_id"]
          },
        ]
      }
      nodes: {
        Row: {
          archive_reason: string | null
          archived_at: string | null
          based_on_release_id: string | null
          based_on_release_kind: string | null
          change_state: string | null
          created_at: string
          created_by: string | null
          id: string
          incorporates_node_id: string | null
          kind: string
          label: string | null
          org_id: string
          parent_id: string | null
          part_id: string
          path: string | null
          promoted_checkin_id: string | null
          release_reason: string | null
          released_at: string | null
          released_by: string | null
          revision_number: number | null
          structural_operation_id: string | null
          updated_at: string
        }
        Insert: {
          archive_reason?: string | null
          archived_at?: string | null
          based_on_release_id?: string | null
          based_on_release_kind?: string | null
          change_state?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          incorporates_node_id?: string | null
          kind: string
          label?: string | null
          org_id: string
          parent_id?: string | null
          part_id: string
          path?: string | null
          promoted_checkin_id?: string | null
          release_reason?: string | null
          released_at?: string | null
          released_by?: string | null
          revision_number?: number | null
          structural_operation_id?: string | null
          updated_at?: string
        }
        Update: {
          archive_reason?: string | null
          archived_at?: string | null
          based_on_release_id?: string | null
          based_on_release_kind?: string | null
          change_state?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          incorporates_node_id?: string | null
          kind?: string
          label?: string | null
          org_id?: string
          parent_id?: string | null
          part_id?: string
          path?: string | null
          promoted_checkin_id?: string | null
          release_reason?: string | null
          released_at?: string | null
          released_by?: string | null
          revision_number?: number | null
          structural_operation_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "nodes_based_on_release_same_part_fkey"
            columns: ["based_on_release_id", "part_id", "based_on_release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "nodes_incorporates_same_part_fkey"
            columns: ["incorporates_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "nodes_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nodes_parent_same_part_fkey"
            columns: ["parent_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "nodes_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "nodes_promoted_checkin_fkey"
            columns: ["org_id", "promoted_checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "nodes_structural_operation_id_fkey"
            columns: ["structural_operation_id"]
            isOneToOne: false
            referencedRelation: "structural_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_deliveries: {
        Row: {
          attempt_count: number
          available_at: string
          created_at: string
          finished_at: string | null
          id: string
          last_error_code: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token: string | null
          org_id: string
          project_id: string
          reasons: Json
          status: string
          thread_id: string
          user_id: string
        }
        Insert: {
          attempt_count?: number
          available_at: string
          created_at?: string
          finished_at?: string | null
          id?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          org_id: string
          project_id: string
          reasons?: Json
          status?: string
          thread_id: string
          user_id: string
        }
        Update: {
          attempt_count?: number
          available_at?: string
          created_at?: string
          finished_at?: string | null
          id?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          org_id?: string
          project_id?: string
          reasons?: Json
          status?: string
          thread_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_deliveries_member_fkey"
            columns: ["org_id", "user_id"]
            isOneToOne: false
            referencedRelation: "org_members"
            referencedColumns: ["org_id", "user_id"]
          },
          {
            foreignKeyName: "notification_deliveries_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_deliveries_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "notification_deliveries_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          channel: string
          id: string
          org_id: string
          project_id: string | null
          source: string
          subscribed: boolean
          topic: string
          updated_at: string
          user_id: string
        }
        Insert: {
          channel?: string
          id?: string
          org_id: string
          project_id?: string | null
          source: string
          subscribed: boolean
          topic: string
          updated_at?: string
          user_id: string
        }
        Update: {
          channel?: string
          id?: string
          org_id?: string
          project_id?: string | null
          source?: string
          subscribed?: boolean
          topic?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_member_fkey"
            columns: ["org_id", "user_id"]
            isOneToOne: false
            referencedRelation: "org_members"
            referencedColumns: ["org_id", "user_id"]
          },
          {
            foreignKeyName: "notification_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_preferences_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      org_api_key_sessions: {
        Row: {
          api_key_id: string
          approve_by: string
          decided_at: string | null
          expires_at: string | null
          id: string
          org_id: string
          requested_at: string
          requested_ip: string | null
          requested_user_agent: string | null
          status: string
          token_hash: string
          user_code: string
        }
        Insert: {
          api_key_id: string
          approve_by: string
          decided_at?: string | null
          expires_at?: string | null
          id?: string
          org_id: string
          requested_at?: string
          requested_ip?: string | null
          requested_user_agent?: string | null
          status?: string
          token_hash: string
          user_code: string
        }
        Update: {
          api_key_id?: string
          approve_by?: string
          decided_at?: string | null
          expires_at?: string | null
          id?: string
          org_id?: string
          requested_at?: string
          requested_ip?: string | null
          requested_user_agent?: string | null
          status?: string
          token_hash?: string
          user_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_api_key_sessions_api_key_id_fkey"
            columns: ["org_id", "api_key_id"]
            isOneToOne: false
            referencedRelation: "org_api_keys"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "org_api_key_sessions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_api_keys: {
        Row: {
          created_at: string
          expires_at: string | null
          id: string
          last_used_at: string | null
          name: string
          org_id: string
          revoked_at: string | null
          revoked_by: string | null
          scopes: string[]
          token_hash: string
          token_hint: string
          user_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          name: string
          org_id: string
          revoked_at?: string | null
          revoked_by?: string | null
          scopes: string[]
          token_hash: string
          token_hint: string
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string | null
          id?: string
          last_used_at?: string | null
          name?: string
          org_id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          scopes?: string[]
          token_hash?: string
          token_hint?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_api_keys_member_fkey"
            columns: ["org_id", "user_id"]
            isOneToOne: false
            referencedRelation: "org_members"
            referencedColumns: ["org_id", "user_id"]
          },
          {
            foreignKeyName: "org_api_keys_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_invite_mail_attempts: {
        Row: {
          actor_user_id: string
          completed_at: string | null
          created_at: string
          error_code: string | null
          id: string
          invite_id: string
          kind: string
          operation_id: string
          org_id: string
          outcome: string
        }
        Insert: {
          actor_user_id: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          id?: string
          invite_id: string
          kind: string
          operation_id: string
          org_id: string
          outcome?: string
        }
        Update: {
          actor_user_id?: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          id?: string
          invite_id?: string
          kind?: string
          operation_id?: string
          org_id?: string
          outcome?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_invite_mail_attempts_org_id_actor_user_id_operation_id_fkey"
            columns: ["org_id", "actor_user_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "org_invite_operation_receipts"
            referencedColumns: ["org_id", "actor_user_id", "operation_id"]
          },
          {
            foreignKeyName: "org_invite_mail_attempts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_invite_operation_receipts: {
        Row: {
          actor_user_id: string
          command: string
          created_at: string
          invite_id: string | null
          operation_id: string
          org_id: string
          request_hash: string
        }
        Insert: {
          actor_user_id: string
          command: string
          created_at?: string
          invite_id?: string | null
          operation_id: string
          org_id: string
          request_hash: string
        }
        Update: {
          actor_user_id?: string
          command?: string
          created_at?: string
          invite_id?: string | null
          operation_id?: string
          org_id?: string
          request_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_invite_operation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_invites: {
        Row: {
          accepted_at: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          org_id: string
          role_key: string
          status: Database["public"]["Enums"]["invite_status"]
          token: string
        }
        Insert: {
          accepted_at?: string | null
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          org_id: string
          role_key: string
          status?: Database["public"]["Enums"]["invite_status"]
          token?: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          org_id?: string
          role_key?: string
          status?: Database["public"]["Enums"]["invite_status"]
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_invites_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_invites_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      org_members: {
        Row: {
          created_at: string
          id: string
          org_id: string
          role_key: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          org_id: string
          role_key: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          org_id?: string
          role_key?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_members_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      org_membership_audit: {
        Row: {
          action: string
          actor_user_id: string | null
          after_role_key: string | null
          before_role_key: string | null
          created_at: string
          id: string
          invite_id: string | null
          metadata: Json
          org_id: string
          project_id: string | null
          target_email: string | null
          target_user_id: string | null
        }
        Insert: {
          action: string
          actor_user_id?: string | null
          after_role_key?: string | null
          before_role_key?: string | null
          created_at?: string
          id?: string
          invite_id?: string | null
          metadata?: Json
          org_id: string
          project_id?: string | null
          target_email?: string | null
          target_user_id?: string | null
        }
        Update: {
          action?: string
          actor_user_id?: string | null
          after_role_key?: string | null
          before_role_key?: string | null
          created_at?: string
          id?: string
          invite_id?: string | null
          metadata?: Json
          org_id?: string
          project_id?: string | null
          target_email?: string | null
          target_user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_membership_audit_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_membership_audit_invite_id_fkey"
            columns: ["org_id", "invite_id"]
            isOneToOne: false
            referencedRelation: "org_invites"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "org_membership_audit_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_membership_audit_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "org_membership_audit_target_user_id_fkey"
            columns: ["target_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      org_security_audit_events: {
        Row: {
          actor_display_name: string | null
          actor_kind: string
          actor_user_id: string | null
          after_state: Json
          before_state: Json
          category: string
          event_type: string
          id: string
          metadata: Json
          occurred_at: string
          operation_id: string | null
          org_id: string
          project_id: string | null
          recorded_at: string
          resource_id: string | null
          resource_type: string
          source_key: string
          target_display_name: string | null
          target_email: string | null
          target_user_id: string | null
        }
        Insert: {
          actor_display_name?: string | null
          actor_kind: string
          actor_user_id?: string | null
          after_state?: Json
          before_state?: Json
          category: string
          event_type: string
          id?: string
          metadata?: Json
          occurred_at?: string
          operation_id?: string | null
          org_id: string
          project_id?: string | null
          recorded_at?: string
          resource_id?: string | null
          resource_type: string
          source_key: string
          target_display_name?: string | null
          target_email?: string | null
          target_user_id?: string | null
        }
        Update: {
          actor_display_name?: string | null
          actor_kind?: string
          actor_user_id?: string | null
          after_state?: Json
          before_state?: Json
          category?: string
          event_type?: string
          id?: string
          metadata?: Json
          occurred_at?: string
          operation_id?: string | null
          org_id?: string
          project_id?: string | null
          recorded_at?: string
          resource_id?: string | null
          resource_type?: string
          source_key?: string
          target_display_name?: string | null
          target_email?: string | null
          target_user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "org_security_audit_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_plan_facts: {
        Row: {
          created_at: string
          lifecycle_state: string
          org_id: string
          plan_key: string
          review_alerted_for: string | null
          review_date: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          lifecycle_state?: string
          org_id: string
          plan_key?: string
          review_alerted_for?: string | null
          review_date?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          lifecycle_state?: string
          org_id?: string
          plan_key?: string
          review_alerted_for?: string | null
          review_date?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_plan_facts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          created_at: string
          id: string
          lifecycle_revision: number
          lifecycle_state: string
          name: string
          org_id: string
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          lifecycle_revision?: number
          lifecycle_state?: string
          name: string
          org_id: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          lifecycle_revision?: number
          lifecycle_state?: string
          name?: string
          org_id?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      part_derivations: {
        Row: {
          cloned_part_id: string
          cloned_release_kind: string | null
          cloned_release_node_id: string
          created_at: string
          operation_id: string
          org_id: string
          part_kind: string
          project_id: string
          source_part_id: string
          source_release_kind: string | null
          source_release_node_id: string
        }
        Insert: {
          cloned_part_id: string
          cloned_release_kind?: string | null
          cloned_release_node_id: string
          created_at?: string
          operation_id: string
          org_id: string
          part_kind: string
          project_id: string
          source_part_id: string
          source_release_kind?: string | null
          source_release_node_id: string
        }
        Update: {
          cloned_part_id?: string
          cloned_release_kind?: string | null
          cloned_release_node_id?: string
          created_at?: string
          operation_id?: string
          org_id?: string
          part_kind?: string
          project_id?: string
          source_part_id?: string
          source_release_kind?: string | null
          source_release_node_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_derivations_cloned_part_fkey"
            columns: ["org_id", "cloned_part_id", "project_id", "part_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "part_derivations_cloned_release_fkey"
            columns: [
              "cloned_release_node_id",
              "cloned_part_id",
              "cloned_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "part_derivations_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "make_independent_operations"
            referencedColumns: ["operation_id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "part_derivations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_derivations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "part_derivations_source_part_fkey"
            columns: ["org_id", "source_part_id", "project_id", "part_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "part_derivations_source_release_fkey"
            columns: [
              "source_release_node_id",
              "source_part_id",
              "source_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
        ]
      }
      part_members: {
        Row: {
          added_at: string
          added_by: string | null
          file_id: string
          org_id: string
          part_id: string
          part_kind: string | null
          role: string
        }
        Insert: {
          added_at?: string
          added_by?: string | null
          file_id: string
          org_id: string
          part_id: string
          part_kind?: string | null
          role: string
        }
        Update: {
          added_at?: string
          added_by?: string | null
          file_id?: string
          org_id?: string
          part_id?: string
          part_kind?: string | null
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_members_file_id_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: true
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "part_members_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_members_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      part_revision_plan_members: {
        Row: {
          created_at: string
          file_id: string
          org_id: string
          plan_id: string
          replaces_file_id: string | null
          role: string
          selected_file_version_id: string | null
          source_kind: string
          upload_reservation_id: string | null
        }
        Insert: {
          created_at?: string
          file_id: string
          org_id: string
          plan_id: string
          replaces_file_id?: string | null
          role: string
          selected_file_version_id?: string | null
          source_kind: string
          upload_reservation_id?: string | null
        }
        Update: {
          created_at?: string
          file_id?: string
          org_id?: string
          plan_id?: string
          replaces_file_id?: string | null
          role?: string
          selected_file_version_id?: string | null
          source_kind?: string
          upload_reservation_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "part_revision_plan_members_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_revision_plan_members_plan_id_fkey"
            columns: ["org_id", "plan_id"]
            isOneToOne: false
            referencedRelation: "part_revision_plans"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "part_revision_plan_members_replaces_file_fkey"
            columns: ["org_id", "replaces_file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "part_revision_plan_members_selected_version_fkey"
            columns: ["org_id", "selected_file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "part_revision_plan_members_upload_fkey"
            columns: ["org_id", "upload_reservation_id", "plan_id", "file_id"]
            isOneToOne: false
            referencedRelation: "file_upload_reservations"
            referencedColumns: ["org_id", "id", "revision_plan_id", "file_id"]
          },
        ]
      }
      part_revision_plans: {
        Row: {
          base_release_id: string
          base_release_kind: string | null
          change_id: string
          change_kind: string | null
          created_at: string
          created_by: string
          expected_latest_snapshot_id: string | null
          id: string
          org_id: string
          part_id: string
          plan_version: number
          project_id: string
          state: string
          submitted_at: string | null
          updated_at: string
        }
        Insert: {
          base_release_id: string
          base_release_kind?: string | null
          change_id: string
          change_kind?: string | null
          created_at?: string
          created_by: string
          expected_latest_snapshot_id?: string | null
          id?: string
          org_id: string
          part_id: string
          plan_version?: number
          project_id: string
          state?: string
          submitted_at?: string | null
          updated_at?: string
        }
        Update: {
          base_release_id?: string
          base_release_kind?: string | null
          change_id?: string
          change_kind?: string | null
          created_at?: string
          created_by?: string
          expected_latest_snapshot_id?: string | null
          id?: string
          org_id?: string
          part_id?: string
          plan_version?: number
          project_id?: string
          state?: string
          submitted_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_revision_plans_base_org_fkey"
            columns: ["org_id", "base_release_id", "base_release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "part_revision_plans_base_same_part_fkey"
            columns: ["base_release_id", "part_id", "base_release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "part_revision_plans_change_org_fkey"
            columns: ["org_id", "change_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "part_revision_plans_change_same_part_fkey"
            columns: ["change_id", "part_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "part_revision_plans_latest_snapshot_same_change_fkey"
            columns: ["org_id", "expected_latest_snapshot_id", "change_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id", "node_id"]
          },
          {
            foreignKeyName: "part_revision_plans_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_revision_plans_part_project_fkey"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "part_revision_plans_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      part_viewer_preferences: {
        Row: {
          created_at: string
          org_id: string
          part_id: string
          preferences: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          org_id: string
          part_id: string
          preferences?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          org_id?: string
          part_id?: string
          preferences?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_viewer_preferences_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_viewer_preferences_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      parts: {
        Row: {
          archived_at: string | null
          archived_by: string | null
          component_ref: string | null
          content_updated_at: string | null
          created_at: string
          created_by: string | null
          current_release_id: string | null
          current_release_kind: string | null
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          id: string
          identity_row_version: number
          kind: string
          name: string
          org_id: string
          parent_kind: string | null
          parent_part_id: string | null
          part_number: string | null
          project_id: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          archived_by?: string | null
          component_ref?: string | null
          content_updated_at?: string | null
          created_at?: string
          created_by?: string | null
          current_release_id?: string | null
          current_release_kind?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          identity_row_version?: number
          kind?: string
          name: string
          org_id: string
          parent_kind?: string | null
          parent_part_id?: string | null
          part_number?: string | null
          project_id: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          archived_by?: string | null
          component_ref?: string | null
          content_updated_at?: string | null
          created_at?: string
          created_by?: string | null
          current_release_id?: string | null
          current_release_kind?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          identity_row_version?: number
          kind?: string
          name?: string
          org_id?: string
          parent_kind?: string | null
          parent_part_id?: string | null
          part_number?: string | null
          project_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "parts_current_release_same_part_fkey"
            columns: ["current_release_id", "id", "current_release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "parts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "parts_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "parts_parent_is_assembly_fkey"
            columns: ["org_id", "parent_part_id", "project_id", "parent_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
        ]
      }
      processing_artifacts: {
        Row: {
          content_sha256: string | null
          created_at: string
          file_version_id: string
          format: string
          generation_id: string
          id: string
          kind: string
          org_id: string
          produced_by_job_id: string | null
          project_id: string | null
          quick_review_item_id: string | null
          size_bytes: number
          storage_path: string
          storage_receipt: Json
          updated_at: string
        }
        Insert: {
          content_sha256?: string | null
          created_at?: string
          file_version_id: string
          format: string
          generation_id?: string
          id?: string
          kind: string
          org_id: string
          produced_by_job_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          size_bytes?: number
          storage_path: string
          storage_receipt?: Json
          updated_at?: string
        }
        Update: {
          content_sha256?: string | null
          created_at?: string
          file_version_id?: string
          format?: string
          generation_id?: string
          id?: string
          kind?: string
          org_id?: string
          produced_by_job_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          size_bytes?: number
          storage_path?: string
          storage_receipt?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "processing_artifacts_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_artifacts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "processing_artifacts_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_artifacts_org_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_artifacts_produced_by_job_id_fkey"
            columns: ["org_id", "produced_by_job_id"]
            isOneToOne: false
            referencedRelation: "processing_jobs"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      processing_job_requests: {
        Row: {
          created_at: string
          file_version_id: string
          id: string
          idempotency_key: string
          job_id: string
          operation_id: string
          org_id: string
          project_id: string | null
          quick_review_item_id: string | null
          request_fingerprint: string
          requested_by_user_id: string
        }
        Insert: {
          created_at?: string
          file_version_id: string
          id?: string
          idempotency_key: string
          job_id: string
          operation_id: string
          org_id: string
          project_id?: string | null
          quick_review_item_id?: string | null
          request_fingerprint: string
          requested_by_user_id: string
        }
        Update: {
          created_at?: string
          file_version_id?: string
          id?: string
          idempotency_key?: string
          job_id?: string
          operation_id?: string
          org_id?: string
          project_id?: string | null
          quick_review_item_id?: string | null
          request_fingerprint?: string
          requested_by_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "processing_job_requests_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_job_requests_job_id_fkey"
            columns: ["org_id", "job_id"]
            isOneToOne: false
            referencedRelation: "processing_jobs"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_job_requests_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "processing_job_requests_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_job_requests_org_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      processing_jobs: {
        Row: {
          attempt_count: number
          available_at: string
          claim_owner: string | null
          claim_token: string | null
          claimed_at: string | null
          completed_at: string | null
          created_at: string
          error_code: string | null
          error_message: string | null
          file_version_id: string
          heartbeat_at: string | null
          id: string
          idempotency_key: string | null
          input_manifest: Json
          input_manifest_hash: string
          lease_expires_at: string | null
          operation_id: string
          org_id: string
          project_id: string | null
          quick_review_item_id: string | null
          reconciled_at: string | null
          request_fingerprint: string | null
          requested_by_user_id: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["processing_job_status"]
          terminal_reason: string | null
          updated_at: string
        }
        Insert: {
          attempt_count?: number
          available_at?: string
          claim_owner?: string | null
          claim_token?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_version_id: string
          heartbeat_at?: string | null
          id?: string
          idempotency_key?: string | null
          input_manifest: Json
          input_manifest_hash: string
          lease_expires_at?: string | null
          operation_id?: string
          org_id: string
          project_id?: string | null
          quick_review_item_id?: string | null
          reconciled_at?: string | null
          request_fingerprint?: string | null
          requested_by_user_id?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["processing_job_status"]
          terminal_reason?: string | null
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          available_at?: string
          claim_owner?: string | null
          claim_token?: string | null
          claimed_at?: string | null
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_version_id?: string
          heartbeat_at?: string | null
          id?: string
          idempotency_key?: string | null
          input_manifest?: Json
          input_manifest_hash?: string
          lease_expires_at?: string | null
          operation_id?: string
          org_id?: string
          project_id?: string | null
          quick_review_item_id?: string | null
          reconciled_at?: string | null
          request_fingerprint?: string | null
          requested_by_user_id?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["processing_job_status"]
          terminal_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "processing_jobs_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_jobs_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "processing_jobs_org_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "processing_jobs_org_quick_review_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      product_structure_backfill_receipts: {
        Row: {
          algorithm_version: number
          completed_at: string
          created_at: string
          history_usage_count: number
          legacy_pin_count: number
          live_usage_count: number
          org_id: string
          project_id: string
          result_fingerprint: string
          root_part_id: string
          snapshot_count: number
          source_fingerprint: string
          updated_at: string
        }
        Insert: {
          algorithm_version: number
          completed_at: string
          created_at?: string
          history_usage_count: number
          legacy_pin_count: number
          live_usage_count: number
          org_id: string
          project_id: string
          result_fingerprint: string
          root_part_id: string
          snapshot_count: number
          source_fingerprint: string
          updated_at?: string
        }
        Update: {
          algorithm_version?: number
          completed_at?: string
          created_at?: string
          history_usage_count?: number
          legacy_pin_count?: number
          live_usage_count?: number
          org_id?: string
          project_id?: string
          result_fingerprint?: string
          root_part_id?: string
          snapshot_count?: number
          source_fingerprint?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_structure_backfill_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_structure_backfill_receipts_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "product_structure_backfill_receipts_root_fkey"
            columns: ["org_id", "root_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      product_structure_operation_items: {
        Row: {
          created_at: string
          item_kind: string
          operation_id: string
          org_id: string
          payload: Json
          position: number
          project_id: string
        }
        Insert: {
          created_at?: string
          item_kind: string
          operation_id: string
          org_id: string
          payload: Json
          position: number
          project_id: string
        }
        Update: {
          created_at?: string
          item_kind?: string
          operation_id?: string
          org_id?: string
          payload?: Json
          position?: number
          project_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_structure_operation_items_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "product_structure_operations"
            referencedColumns: ["id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "product_structure_operation_items_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_structure_operation_items_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      product_structure_operation_parents: {
        Row: {
          change_node_id: string | null
          change_node_kind: string | null
          created_at: string
          expected_release_id: string
          expected_release_kind: string
          operation_id: string
          org_id: string
          parent_kind: string
          parent_part_id: string
          project_id: string
          request_state: string | null
          result_release_id: string | null
          result_release_kind: string | null
          updated_at: string
        }
        Insert: {
          change_node_id?: string | null
          change_node_kind?: string | null
          created_at?: string
          expected_release_id: string
          expected_release_kind?: string
          operation_id: string
          org_id: string
          parent_kind?: string
          parent_part_id: string
          project_id: string
          request_state?: string | null
          result_release_id?: string | null
          result_release_kind?: string | null
          updated_at?: string
        }
        Update: {
          change_node_id?: string | null
          change_node_kind?: string | null
          created_at?: string
          expected_release_id?: string
          expected_release_kind?: string
          operation_id?: string
          org_id?: string
          parent_kind?: string
          parent_part_id?: string
          project_id?: string
          request_state?: string | null
          result_release_id?: string | null
          result_release_kind?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_structure_operation_parents_change_fkey"
            columns: ["change_node_id", "parent_part_id", "change_node_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_expected_fkey"
            columns: [
              "expected_release_id",
              "parent_part_id",
              "expected_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_operation_scope_fkey"
            columns: ["operation_id", "org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "product_structure_operations"
            referencedColumns: ["id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_parent_fkey"
            columns: ["org_id", "parent_part_id", "project_id", "parent_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "product_structure_operation_parents_result_fkey"
            columns: [
              "result_release_id",
              "parent_part_id",
              "result_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
        ]
      }
      product_structure_operations: {
        Row: {
          actor_user_id: string | null
          captured_epoch: number
          captured_flow_mode: string
          command_kind: string
          completed_at: string | null
          created_at: string
          error_code: string | null
          id: string
          idempotency_key: string
          intent_fingerprint: string
          org_id: string
          project_id: string
          result: Json | null
          state: string
          updated_at: string
        }
        Insert: {
          actor_user_id?: string | null
          captured_epoch: number
          captured_flow_mode: string
          command_kind: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          id?: string
          idempotency_key: string
          intent_fingerprint: string
          org_id: string
          project_id: string
          result?: Json | null
          state: string
          updated_at?: string
        }
        Update: {
          actor_user_id?: string | null
          captured_epoch?: number
          captured_flow_mode?: string
          command_kind?: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          id?: string
          idempotency_key?: string
          intent_fingerprint?: string
          org_id?: string
          project_id?: string
          result?: Json | null
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_structure_operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_structure_operations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          email: string
          full_name: string
          id: string
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          email: string
          full_name?: string
          id: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      project_audit_events: {
        Row: {
          actor_display_name: string | null
          actor_kind: string | null
          actor_org_id: string | null
          actor_org_role_key: string | null
          actor_project_role_key: string | null
          actor_user_id: string | null
          correlation_id: string | null
          event_at: string
          id: string
          initiated_by_user_id: string | null
          metadata: Json
          org_id: string
          payload_hash: string | null
          project_id: string
          recorded_at: string
          request_id: string | null
          source_event_type: string
          source_row_id: string
          source_table: string
        }
        Insert: {
          actor_display_name?: string | null
          actor_kind?: string | null
          actor_org_id?: string | null
          actor_org_role_key?: string | null
          actor_project_role_key?: string | null
          actor_user_id?: string | null
          correlation_id?: string | null
          event_at: string
          id?: string
          initiated_by_user_id?: string | null
          metadata?: Json
          org_id: string
          payload_hash?: string | null
          project_id: string
          recorded_at?: string
          request_id?: string | null
          source_event_type: string
          source_row_id: string
          source_table: string
        }
        Update: {
          actor_display_name?: string | null
          actor_kind?: string | null
          actor_org_id?: string | null
          actor_org_role_key?: string | null
          actor_project_role_key?: string | null
          actor_user_id?: string | null
          correlation_id?: string | null
          event_at?: string
          id?: string
          initiated_by_user_id?: string | null
          metadata?: Json
          org_id?: string
          payload_hash?: string | null
          project_id?: string
          recorded_at?: string
          request_id?: string | null
          source_event_type?: string
          source_row_id?: string
          source_table?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_audit_events_actor_org_id_fkey"
            columns: ["org_id", "actor_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_audit_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_audit_events_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      project_delete_operation_receipts: {
        Row: {
          deleted_at: string
          operation_id: string
          org_id: string
          payload_hash: string
          project_ids: string[]
          requested_by: string
        }
        Insert: {
          deleted_at?: string
          operation_id: string
          org_id: string
          payload_hash: string
          project_ids: string[]
          requested_by: string
        }
        Update: {
          deleted_at?: string
          operation_id?: string
          org_id?: string
          payload_hash?: string
          project_ids?: string[]
          requested_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_delete_operation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_delete_operation_receipts_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_deletion_receipts: {
        Row: {
          deleted_at: string
          drawing_deletion_items: Json
          org_id: string
          project_id: string
          requested_by: string
        }
        Insert: {
          deleted_at?: string
          drawing_deletion_items?: Json
          org_id: string
          project_id: string
          requested_by: string
        }
        Update: {
          deleted_at?: string
          drawing_deletion_items?: Json
          org_id?: string
          project_id?: string
          requested_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_deletion_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_deletion_receipts_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_draft_files: {
        Row: {
          created_at: string
          draft_id: string
          file_name: string
          file_size_bytes: number
          file_type: Database["public"]["Enums"]["file_type"]
          id: string
          mime_type: string
          org_id: string
          prepared_file_id: string | null
          prepared_file_version_id: string | null
          prepared_storage_path: string | null
          storage_path: string
          updated_at: string
          upload_order: number
          user_id: string
        }
        Insert: {
          created_at?: string
          draft_id: string
          file_name: string
          file_size_bytes?: number
          file_type: Database["public"]["Enums"]["file_type"]
          id?: string
          mime_type?: string
          org_id: string
          prepared_file_id?: string | null
          prepared_file_version_id?: string | null
          prepared_storage_path?: string | null
          storage_path: string
          updated_at?: string
          upload_order?: number
          user_id: string
        }
        Update: {
          created_at?: string
          draft_id?: string
          file_name?: string
          file_size_bytes?: number
          file_type?: Database["public"]["Enums"]["file_type"]
          id?: string
          mime_type?: string
          org_id?: string
          prepared_file_id?: string | null
          prepared_file_version_id?: string | null
          prepared_storage_path?: string | null
          storage_path?: string
          updated_at?: string
          upload_order?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_draft_files_draft_id_fkey"
            columns: ["org_id", "draft_id"]
            isOneToOne: false
            referencedRelation: "project_drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_draft_files_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_draft_files_prepared_file_id_fkey"
            columns: ["org_id", "prepared_file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_draft_files_prepared_file_version_id_fkey"
            columns: ["org_id", "prepared_file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_draft_files_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_draft_finalize_receipts: {
        Row: {
          actor_user_id: string
          created_at: string
          draft_id: string
          operation_id: string
          org_id: string
          request_hash: string
          result: Json
        }
        Insert: {
          actor_user_id: string
          created_at?: string
          draft_id: string
          operation_id: string
          org_id: string
          request_hash: string
          result: Json
        }
        Update: {
          actor_user_id?: string
          created_at?: string
          draft_id?: string
          operation_id?: string
          org_id?: string
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "project_draft_finalize_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      project_drafts: {
        Row: {
          created_at: string
          extracted: Json
          form_fields: Json
          id: string
          org_id: string
          prepared_at: string | null
          prepared_project_id: string | null
          template_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          extracted?: Json
          form_fields?: Json
          id?: string
          org_id: string
          prepared_at?: string | null
          prepared_project_id?: string | null
          template_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          extracted?: Json
          form_fields?: Json
          id?: string
          org_id?: string
          prepared_at?: string | null
          prepared_project_id?: string | null
          template_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_drafts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_drafts_prepared_project_id_fkey"
            columns: ["org_id", "prepared_project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_drafts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_drawing_deletions: {
        Row: {
          bucket_id: string
          completed_at: string | null
          created_at: string
          id: string
          is_unfinalized_upload_cleanup: boolean
          org_id: string
          project_id: string
          requested_by: string | null
          storage_path: string
        }
        Insert: {
          bucket_id?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          is_unfinalized_upload_cleanup?: boolean
          org_id: string
          project_id: string
          requested_by?: string | null
          storage_path: string
        }
        Update: {
          bucket_id?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          is_unfinalized_upload_cleanup?: boolean
          org_id?: string
          project_id?: string
          requested_by?: string | null
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_drawing_deletions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_drawing_deletions_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_file_name_reservations: {
        Row: {
          consumed_at: string | null
          created_at: string
          expires_at: string
          file_upload_reservation_id: string | null
          final_name: string
          id: string
          make_independent_operation_id: string | null
          normalized_name: string | null
          object_position: number | null
          org_id: string
          owner_kind: string
          project_id: string
          released_at: string | null
          state: string
          updated_at: string
        }
        Insert: {
          consumed_at?: string | null
          created_at?: string
          expires_at: string
          file_upload_reservation_id?: string | null
          final_name: string
          id?: string
          make_independent_operation_id?: string | null
          normalized_name?: string | null
          object_position?: number | null
          org_id: string
          owner_kind: string
          project_id: string
          released_at?: string | null
          state?: string
          updated_at?: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          file_upload_reservation_id?: string | null
          final_name?: string
          id?: string
          make_independent_operation_id?: string | null
          normalized_name?: string | null
          object_position?: number | null
          org_id?: string
          owner_kind?: string
          project_id?: string
          released_at?: string | null
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_file_name_reservations_make_independent_owner_fkey"
            columns: [
              "make_independent_operation_id",
              "object_position",
              "org_id",
              "project_id",
            ]
            isOneToOne: false
            referencedRelation: "make_independent_object_copies"
            referencedColumns: [
              "operation_id",
              "position",
              "org_id",
              "project_id",
            ]
          },
          {
            foreignKeyName: "project_file_name_reservations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_file_name_reservations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_file_name_reservations_upload_owner_fkey"
            columns: ["org_id", "file_upload_reservation_id"]
            isOneToOne: false
            referencedRelation: "file_upload_reservations"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      project_group_memberships: {
        Row: {
          added_by: string | null
          created_at: string
          group_id: string
          org_id: string
          project_id: string
        }
        Insert: {
          added_by?: string | null
          created_at?: string
          group_id: string
          org_id: string
          project_id: string
        }
        Update: {
          added_by?: string | null
          created_at?: string
          group_id?: string
          org_id?: string
          project_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_group_memberships_added_by_fkey"
            columns: ["added_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_group_memberships_group_fkey"
            columns: ["org_id", "group_id"]
            isOneToOne: false
            referencedRelation: "project_groups"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_group_memberships_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      project_groups: {
        Row: {
          created_at: string
          creation_operation_id: string | null
          creation_request_hash: string | null
          creator_user_id: string
          deleted_at: string | null
          description: string | null
          id: string
          name: string
          org_id: string
          restore_project_ids: string[] | null
          updated_at: string
          version: number
          visibility: string
        }
        Insert: {
          created_at?: string
          creation_operation_id?: string | null
          creation_request_hash?: string | null
          creator_user_id: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name: string
          org_id: string
          restore_project_ids?: string[] | null
          updated_at?: string
          version?: number
          visibility?: string
        }
        Update: {
          created_at?: string
          creation_operation_id?: string | null
          creation_request_hash?: string | null
          creator_user_id?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name?: string
          org_id?: string
          restore_project_ids?: string[] | null
          updated_at?: string
          version?: number
          visibility?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_groups_creator_user_id_fkey"
            columns: ["creator_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_groups_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      project_guest_access: {
        Row: {
          accepted_email: string
          created_at: string
          id: string
          org_id: string
          project_id: string
          share_link_id: string
          user_id: string
        }
        Insert: {
          accepted_email: string
          created_at?: string
          id?: string
          org_id: string
          project_id: string
          share_link_id: string
          user_id: string
        }
        Update: {
          accepted_email?: string
          created_at?: string
          id?: string
          org_id?: string
          project_id?: string
          share_link_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_guest_access_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_guest_access_org_id_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_guest_access_org_id_share_link_id_project_id_fkey"
            columns: ["org_id", "share_link_id", "project_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "project_guest_access_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_members: {
        Row: {
          added_at: string
          added_by: string | null
          id: string
          kind: Database["public"]["Enums"]["participant_kind"]
          last_active: string | null
          org_id: string
          permissions_added: string[]
          permissions_removed: string[]
          project_id: string
          review_participant_grant: boolean
          role_key: string
          user_id: string
        }
        Insert: {
          added_at?: string
          added_by?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["participant_kind"]
          last_active?: string | null
          org_id: string
          permissions_added?: string[]
          permissions_removed?: string[]
          project_id: string
          review_participant_grant?: boolean
          role_key: string
          user_id: string
        }
        Update: {
          added_at?: string
          added_by?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["participant_kind"]
          last_active?: string | null
          org_id?: string
          permissions_added?: string[]
          permissions_removed?: string[]
          project_id?: string
          review_participant_grant?: boolean
          role_key?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_members_added_by_fkey"
            columns: ["added_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_members_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_members_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_model_structure_deletions: {
        Row: {
          actor_user_id: string
          bucket_id: string
          completed_at: string | null
          created_at: string
          file_version_id: string
          id: string
          operation_id: string
          org_id: string
          project_id: string
          storage_prefix: string
        }
        Insert: {
          actor_user_id: string
          bucket_id?: string
          completed_at?: string | null
          created_at?: string
          file_version_id: string
          id?: string
          operation_id: string
          org_id: string
          project_id: string
          storage_prefix: string
        }
        Update: {
          actor_user_id?: string
          bucket_id?: string
          completed_at?: string | null
          created_at?: string
          file_version_id?: string
          id?: string
          operation_id?: string
          org_id?: string
          project_id?: string
          storage_prefix?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_model_structure_deletions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      project_personal_states: {
        Row: {
          field_versions: Json
          org_id: string
          preferences: Json
          preferences_initialized: boolean
          recents: Json
          recents_initialized: boolean
          user_id: string
        }
        Insert: {
          field_versions?: Json
          org_id: string
          preferences?: Json
          preferences_initialized?: boolean
          recents?: Json
          recents_initialized?: boolean
          user_id: string
        }
        Update: {
          field_versions?: Json
          org_id?: string
          preferences?: Json
          preferences_initialized?: boolean
          recents?: Json
          recents_initialized?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_personal_states_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_personal_states_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      project_product_roots: {
        Row: {
          compatibility_latched_at: string | null
          compatibility_latched_by_operation_id: string | null
          created_at: string
          created_by: string | null
          org_id: string
          project_id: string
          root_kind: string | null
          root_part_id: string
          structure_epoch: number
        }
        Insert: {
          compatibility_latched_at?: string | null
          compatibility_latched_by_operation_id?: string | null
          created_at?: string
          created_by?: string | null
          org_id: string
          project_id: string
          root_kind?: string | null
          root_part_id: string
          structure_epoch?: number
        }
        Update: {
          compatibility_latched_at?: string | null
          compatibility_latched_by_operation_id?: string | null
          created_at?: string
          created_by?: string | null
          org_id?: string
          project_id?: string
          root_kind?: string | null
          root_part_id?: string
          structure_epoch?: number
        }
        Relationships: [
          {
            foreignKeyName: "project_product_roots_compatibility_operation_fkey"
            columns: [
              "compatibility_latched_by_operation_id",
              "org_id",
              "project_id",
            ]
            isOneToOne: false
            referencedRelation: "product_structure_operations"
            referencedColumns: ["id", "org_id", "project_id"]
          },
          {
            foreignKeyName: "project_product_roots_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_product_roots_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "project_product_roots_root_is_assembly_fkey"
            columns: ["org_id", "root_part_id", "project_id", "root_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id", "kind"]
          },
        ]
      }
      projects: {
        Row: {
          content_updated_at: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          name: string | null
          org_id: string
          project_number: string | null
          recents_epoch: number
          status: Database["public"]["Enums"]["project_status"]
          updated_at: string
        }
        Insert: {
          content_updated_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name?: string | null
          org_id: string
          project_number?: string | null
          recents_epoch?: number
          status?: Database["public"]["Enums"]["project_status"]
          updated_at?: string
        }
        Update: {
          content_updated_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name?: string | null
          org_id?: string
          project_number?: string | null
          recents_epoch?: number
          status?: Database["public"]["Enums"]["project_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "projects_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projects_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      quick_review_assignments: {
        Row: {
          assigned_at: string
          assigned_by: string
          created_root_release_id: string | null
          file_id: string
          file_version_id: string
          operation_id: string
          org_id: string
          part_id: string
          part_release_id: string
          project_id: string
          quick_review_item_id: string
        }
        Insert: {
          assigned_at?: string
          assigned_by: string
          created_root_release_id?: string | null
          file_id: string
          file_version_id: string
          operation_id: string
          org_id: string
          part_id: string
          part_release_id: string
          project_id: string
          quick_review_item_id: string
        }
        Update: {
          assigned_at?: string
          assigned_by?: string
          created_root_release_id?: string | null
          file_id?: string
          file_version_id?: string
          operation_id?: string
          org_id?: string
          part_id?: string
          part_release_id?: string
          project_id?: string
          quick_review_item_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "quick_review_assignments_org_id_created_root_release_id_fkey"
            columns: ["org_id", "created_root_release_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_file_id_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_part_release_id_fkey"
            columns: ["org_id", "part_release_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "quick_review_assignments_org_id_quick_review_item_id_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      quick_review_items: {
        Row: {
          created_at: string
          created_by: string
          expires_at: string
          id: string
          last_activity_at: string
          org_id: string
          state: Database["public"]["Enums"]["quick_review_state"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          last_activity_at: string
          org_id: string
          state?: Database["public"]["Enums"]["quick_review_state"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          last_activity_at?: string
          org_id?: string
          state?: Database["public"]["Enums"]["quick_review_state"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quick_review_items_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quick_review_items_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      related_file_associations: {
        Row: {
          associated_at: string
          associated_by: string
          associated_operation_id: string
          checkin_id: string
          classification: string
          file_version_id: string
          id: string
          org_id: string
          removed_at: string | null
          removed_by: string | null
          removed_operation_id: string | null
        }
        Insert: {
          associated_at?: string
          associated_by: string
          associated_operation_id: string
          checkin_id: string
          classification: string
          file_version_id: string
          id?: string
          org_id: string
          removed_at?: string | null
          removed_by?: string | null
          removed_operation_id?: string | null
        }
        Update: {
          associated_at?: string
          associated_by?: string
          associated_operation_id?: string
          checkin_id?: string
          classification?: string
          file_version_id?: string
          id?: string
          org_id?: string
          removed_at?: string | null
          removed_by?: string | null
          removed_operation_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "related_file_associations_associated_by_fkey"
            columns: ["associated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "related_file_associations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "related_file_associations_removed_by_fkey"
            columns: ["removed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "related_file_associations_tenant_checkin_fkey"
            columns: ["org_id", "checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "related_file_associations_tenant_file_version_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      release_notices: {
        Row: {
          change_id: string
          change_kind: string | null
          created_at: string
          created_by: string
          cut_in_date: string | null
          disposition_note: string
          id: string
          org_id: string
          part_id: string
          project_id: string
          promoted_checkin_id: string
          release_id: string
          release_kind: string | null
          review_decided_at: string
          review_decision_id: string
          review_session_id: string
        }
        Insert: {
          change_id: string
          change_kind?: string | null
          created_at?: string
          created_by: string
          cut_in_date?: string | null
          disposition_note: string
          id?: string
          org_id: string
          part_id: string
          project_id: string
          promoted_checkin_id: string
          release_id: string
          release_kind?: string | null
          review_decided_at: string
          review_decision_id: string
          review_session_id: string
        }
        Update: {
          change_id?: string
          change_kind?: string | null
          created_at?: string
          created_by?: string
          cut_in_date?: string | null
          disposition_note?: string
          id?: string
          org_id?: string
          part_id?: string
          project_id?: string
          promoted_checkin_id?: string
          release_id?: string
          release_kind?: string | null
          review_decided_at?: string
          review_decision_id?: string
          review_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "release_notices_change_org_fkey"
            columns: ["org_id", "change_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "release_notices_change_same_part_fkey"
            columns: ["change_id", "part_id", "change_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "release_notices_checkin_fkey"
            columns: ["org_id", "promoted_checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "release_notices_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "release_notices_part_project_fkey"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "release_notices_release_checkin_fkey"
            columns: ["org_id", "release_id", "promoted_checkin_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "promoted_checkin_id"]
          },
          {
            foreignKeyName: "release_notices_release_org_fkey"
            columns: ["org_id", "release_id", "release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "release_notices_release_same_part_fkey"
            columns: ["release_id", "part_id", "release_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "release_notices_review_decision_fkey"
            columns: [
              "org_id",
              "review_decision_id",
              "review_session_id",
              "promoted_checkin_id",
            ]
            isOneToOne: false
            referencedRelation: "review_decisions"
            referencedColumns: [
              "org_id",
              "id",
              "review_session_id",
              "checkin_id",
            ]
          },
          {
            foreignKeyName: "release_notices_review_session_fkey"
            columns: ["org_id", "review_session_id", "promoted_checkin_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id", "checkin_id"]
          },
        ]
      }
      report_runs: {
        Row: {
          attempt_count: number
          available_at: string
          completed_at: string | null
          created_at: string
          error_code: string | null
          error_message: string | null
          file_id: string | null
          file_version_id: string | null
          heartbeat_at: string | null
          id: string
          idempotency_key: string
          include_ai: boolean
          input_manifest: Json | null
          input_manifest_hash: string | null
          input_snapshot_at: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token: string | null
          model_name: string | null
          operation_id: string
          org_id: string
          payload_hash: string | null
          payload_json: Json | null
          payload_version: string | null
          project_id: string
          prompt_version: string | null
          report_type: Database["public"]["Enums"]["report_type"]
          request_fingerprint: string
          requested_by_user_id: string | null
          result_json: Json | null
          result_markdown: string | null
          retry_count: number
          review_session_id: string | null
          revision: number
          revision_set_id: string | null
          snapshot_at: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["report_run_status"]
          terminal_receipt: Json | null
        }
        Insert: {
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_id?: string | null
          file_version_id?: string | null
          heartbeat_at?: string | null
          id?: string
          idempotency_key?: string
          include_ai?: boolean
          input_manifest?: Json | null
          input_manifest_hash?: string | null
          input_snapshot_at?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          model_name?: string | null
          operation_id?: string
          org_id: string
          payload_hash?: string | null
          payload_json?: Json | null
          payload_version?: string | null
          project_id: string
          prompt_version?: string | null
          report_type: Database["public"]["Enums"]["report_type"]
          request_fingerprint?: string
          requested_by_user_id?: string | null
          result_json?: Json | null
          result_markdown?: string | null
          retry_count?: number
          review_session_id?: string | null
          revision?: number
          revision_set_id?: string | null
          snapshot_at?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["report_run_status"]
          terminal_receipt?: Json | null
        }
        Update: {
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          file_id?: string | null
          file_version_id?: string | null
          heartbeat_at?: string | null
          id?: string
          idempotency_key?: string
          include_ai?: boolean
          input_manifest?: Json | null
          input_manifest_hash?: string | null
          input_snapshot_at?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token?: string | null
          model_name?: string | null
          operation_id?: string
          org_id?: string
          payload_hash?: string | null
          payload_json?: Json | null
          payload_version?: string | null
          project_id?: string
          prompt_version?: string | null
          report_type?: Database["public"]["Enums"]["report_type"]
          request_fingerprint?: string
          requested_by_user_id?: string | null
          result_json?: Json | null
          result_markdown?: string | null
          retry_count?: number
          review_session_id?: string | null
          revision?: number
          revision_set_id?: string | null
          snapshot_at?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["report_run_status"]
          terminal_receipt?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "report_runs_file_id_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "report_runs_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "report_runs_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "report_runs_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "report_runs_review_session_id_fkey"
            columns: ["org_id", "review_session_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      review_command_receipts: {
        Row: {
          actor_user_id: string
          command_kind: string
          created_at: string
          idempotency_key: string
          operation_id: string
          org_id: string
          project_id: string
          request_hash: string
          result: Json
        }
        Insert: {
          actor_user_id: string
          command_kind: string
          created_at?: string
          idempotency_key: string
          operation_id: string
          org_id: string
          project_id: string
          request_hash: string
          result: Json
        }
        Update: {
          actor_user_id?: string
          command_kind?: string
          created_at?: string
          idempotency_key?: string
          operation_id?: string
          org_id?: string
          project_id?: string
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "review_command_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      review_decisions: {
        Row: {
          checkin_id: string | null
          created_at: string
          decided_at: string
          decided_by: string | null
          decision_note: string
          id: string
          org_id: string
          outcome: Database["public"]["Enums"]["review_decision_outcome"]
          project_id: string | null
          review_session_id: string
          unresolved_issue_acknowledged: boolean
          unresolved_issue_snapshot: Json
          updated_at: string
        }
        Insert: {
          checkin_id?: string | null
          created_at?: string
          decided_at?: string
          decided_by?: string | null
          decision_note: string
          id?: string
          org_id: string
          outcome: Database["public"]["Enums"]["review_decision_outcome"]
          project_id?: string | null
          review_session_id: string
          unresolved_issue_acknowledged?: boolean
          unresolved_issue_snapshot?: Json
          updated_at?: string
        }
        Update: {
          checkin_id?: string | null
          created_at?: string
          decided_at?: string
          decided_by?: string | null
          decision_note?: string
          id?: string
          org_id?: string
          outcome?: Database["public"]["Enums"]["review_decision_outcome"]
          project_id?: string | null
          review_session_id?: string
          unresolved_issue_acknowledged?: boolean
          unresolved_issue_snapshot?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_decisions_decided_by_fkey"
            columns: ["decided_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_decisions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_decisions_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "review_decisions_review_session_id_fkey"
            columns: ["org_id", "review_session_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "review_decisions_session_checkin_fk"
            columns: ["org_id", "review_session_id", "checkin_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id", "checkin_id"]
          },
          {
            foreignKeyName: "review_decisions_session_project_fk"
            columns: ["org_id", "review_session_id", "project_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id", "project_id"]
          },
        ]
      }
      review_session_assignees: {
        Row: {
          assigned_at: string
          assigned_by: string | null
          completed_at: string | null
          org_id: string
          responsibility: Database["public"]["Enums"]["review_participant_role"]
          session_id: string
          user_id: string
        }
        Insert: {
          assigned_at?: string
          assigned_by?: string | null
          completed_at?: string | null
          org_id: string
          responsibility?: Database["public"]["Enums"]["review_participant_role"]
          session_id: string
          user_id: string
        }
        Update: {
          assigned_at?: string
          assigned_by?: string | null
          completed_at?: string | null
          org_id?: string
          responsibility?: Database["public"]["Enums"]["review_participant_role"]
          session_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_session_assignees_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_session_assignees_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_session_assignees_session_id_fkey"
            columns: ["org_id", "session_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "review_session_assignees_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      review_sessions: {
        Row: {
          checkin_id: string | null
          closed_at: string | null
          context_note: string | null
          created_at: string
          created_by: string | null
          due_at: string | null
          engineering_context: Json
          id: string
          org_id: string
          project_id: string | null
          requested_at: string
          session_type: string
          status: Database["public"]["Enums"]["review_session_status"]
          title: string | null
          updated_at: string
        }
        Insert: {
          checkin_id?: string | null
          closed_at?: string | null
          context_note?: string | null
          created_at?: string
          created_by?: string | null
          due_at?: string | null
          engineering_context?: Json
          id?: string
          org_id: string
          project_id?: string | null
          requested_at?: string
          session_type?: string
          status?: Database["public"]["Enums"]["review_session_status"]
          title?: string | null
          updated_at?: string
        }
        Update: {
          checkin_id?: string | null
          closed_at?: string | null
          context_note?: string | null
          created_at?: string
          created_by?: string | null
          due_at?: string | null
          engineering_context?: Json
          id?: string
          org_id?: string
          project_id?: string | null
          requested_at?: string
          session_type?: string
          status?: Database["public"]["Enums"]["review_session_status"]
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_sessions_checkin_id_fkey"
            columns: ["org_id", "checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "review_sessions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_sessions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_sessions_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      revision_children: {
        Row: {
          child_part_id: string
          child_release_kind: string | null
          child_release_node_id: string
          created_at: string
          org_id: string
          parent_kind: string | null
          parent_part_id: string
          release_node_id: string
          release_node_kind: string | null
        }
        Insert: {
          child_part_id: string
          child_release_kind?: string | null
          child_release_node_id: string
          created_at?: string
          org_id: string
          parent_kind?: string | null
          parent_part_id: string
          release_node_id: string
          release_node_kind?: string | null
        }
        Update: {
          child_part_id?: string
          child_release_kind?: string | null
          child_release_node_id?: string
          created_at?: string
          org_id?: string
          parent_kind?: string | null
          parent_part_id?: string
          release_node_id?: string
          release_node_kind?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "revision_children_child_part_fkey"
            columns: ["org_id", "child_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "revision_children_child_release_fkey"
            columns: [
              "child_release_node_id",
              "child_part_id",
              "child_release_kind",
            ]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
          {
            foreignKeyName: "revision_children_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "revision_children_parent_is_assembly_fkey"
            columns: ["org_id", "parent_part_id", "parent_kind"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "kind"]
          },
          {
            foreignKeyName: "revision_children_release_node_fkey"
            columns: ["release_node_id", "parent_part_id", "release_node_kind"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id", "kind"]
          },
        ]
      }
      share_email_challenges: {
        Row: {
          attempts: number
          code_digest: string
          consumed_at: string | null
          created_at: string
          display_name: string
          email: string
          expires_at: string
          id: string
          org_id: string
          share_link_id: string
        }
        Insert: {
          attempts?: number
          code_digest: string
          consumed_at?: string | null
          created_at?: string
          display_name: string
          email: string
          expires_at: string
          id?: string
          org_id: string
          share_link_id: string
        }
        Update: {
          attempts?: number
          code_digest?: string
          consumed_at?: string | null
          created_at?: string
          display_name?: string
          email?: string
          expires_at?: string
          id?: string
          org_id?: string
          share_link_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "share_email_challenges_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_email_challenges_org_id_share_link_id_fkey"
            columns: ["org_id", "share_link_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      share_link_visitors: {
        Row: {
          display_name: string
          email: string | null
          email_verified_at: string | null
          first_seen_at: string
          id: string
          last_seen_at: string
          org_id: string
          session_digest: string | null
          session_expires_at: string | null
          share_link_id: string
          user_id: string | null
        }
        Insert: {
          display_name: string
          email?: string | null
          email_verified_at?: string | null
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          org_id: string
          session_digest?: string | null
          session_expires_at?: string | null
          share_link_id: string
          user_id?: string | null
        }
        Update: {
          display_name?: string
          email?: string | null
          email_verified_at?: string | null
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          org_id?: string
          session_digest?: string | null
          session_expires_at?: string | null
          share_link_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "share_link_visitors_link_fkey"
            columns: ["org_id", "share_link_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_link_visitors_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_link_visitors_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      share_proposal_uploads: {
        Row: {
          checksum_sha256: string
          content_type: string
          created_at: string
          expires_at: string
          file_name: string
          file_type: string
          id: string
          org_id: string
          proposal_id: string
          replace_file_version_id: string | null
          size_bytes: number
          slot: string
          state: string
          storage_path: string
        }
        Insert: {
          checksum_sha256: string
          content_type: string
          created_at?: string
          expires_at: string
          file_name: string
          file_type: string
          id: string
          org_id: string
          proposal_id: string
          replace_file_version_id?: string | null
          size_bytes: number
          slot: string
          state?: string
          storage_path: string
        }
        Update: {
          checksum_sha256?: string
          content_type?: string
          created_at?: string
          expires_at?: string
          file_name?: string
          file_type?: string
          id?: string
          org_id?: string
          proposal_id?: string
          replace_file_version_id?: string | null
          size_bytes?: number
          slot?: string
          state?: string
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "share_proposal_uploads_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_proposal_uploads_org_id_proposal_id_fkey"
            columns: ["org_id", "proposal_id"]
            isOneToOne: false
            referencedRelation: "share_proposals"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposal_uploads_org_id_replace_file_version_id_fkey"
            columns: ["org_id", "replace_file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      share_proposals: {
        Row: {
          applied_draft_id: string | null
          author_user_id: string
          baseline: Json
          baseline_draft_id: string | null
          baseline_release_node_id: string
          changes: Json
          created_at: string
          id: string
          org_id: string
          part_id: string
          project_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          share_link_id: string
          state: string
          updated_at: string
        }
        Insert: {
          applied_draft_id?: string | null
          author_user_id: string
          baseline: Json
          baseline_draft_id?: string | null
          baseline_release_node_id: string
          changes?: Json
          created_at?: string
          id: string
          org_id: string
          part_id: string
          project_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          share_link_id: string
          state?: string
          updated_at?: string
        }
        Update: {
          applied_draft_id?: string | null
          author_user_id?: string
          baseline?: Json
          baseline_draft_id?: string | null
          baseline_release_node_id?: string
          changes?: Json
          created_at?: string
          id?: string
          org_id?: string
          part_id?: string
          project_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          share_link_id?: string
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "share_proposals_author_user_id_fkey"
            columns: ["author_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_proposals_baseline_release_node_id_part_id_fkey"
            columns: ["baseline_release_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_applied_draft_id_fkey"
            columns: ["org_id", "applied_draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_baseline_draft_id_fkey"
            columns: ["org_id", "baseline_draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposals_org_id_share_link_id_fkey"
            columns: ["org_id", "share_link_id"]
            isOneToOne: false
            referencedRelation: "node_snapshot_share_links"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "share_proposals_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      structural_operations: {
        Row: {
          created_at: string
          created_by: string
          destination_parent_id: string | null
          destination_release_node_id: string | null
          executed_at: string | null
          id: string
          kind: string
          org_id: string
          project_id: string
          source_parent_id: string
          source_release_node_id: string | null
          state: string
          target_part_id: string
        }
        Insert: {
          created_at?: string
          created_by: string
          destination_parent_id?: string | null
          destination_release_node_id?: string | null
          executed_at?: string | null
          id?: string
          kind: string
          org_id: string
          project_id: string
          source_parent_id: string
          source_release_node_id?: string | null
          state?: string
          target_part_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          destination_parent_id?: string | null
          destination_release_node_id?: string | null
          executed_at?: string | null
          id?: string
          kind?: string
          org_id?: string
          project_id?: string
          source_parent_id?: string
          source_release_node_id?: string | null
          state?: string
          target_part_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "structural_operations_destination_fkey"
            columns: ["org_id", "destination_parent_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "structural_operations_destination_release_fkey"
            columns: ["destination_release_node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "structural_operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "structural_operations_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "structural_operations_source_fkey"
            columns: ["org_id", "source_parent_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "structural_operations_source_release_fkey"
            columns: ["source_release_node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "structural_operations_target_fkey"
            columns: ["org_id", "target_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      sub_milestones: {
        Row: {
          code: string
          id: string
          label: string
          milestone_id: string
          org_id: string
          owner: string | null
          started: string | null
          status: Database["public"]["Enums"]["sub_milestone_status"]
          target: string | null
        }
        Insert: {
          code: string
          id?: string
          label: string
          milestone_id: string
          org_id: string
          owner?: string | null
          started?: string | null
          status?: Database["public"]["Enums"]["sub_milestone_status"]
          target?: string | null
        }
        Update: {
          code?: string
          id?: string
          label?: string
          milestone_id?: string
          org_id?: string
          owner?: string | null
          started?: string | null
          status?: Database["public"]["Enums"]["sub_milestone_status"]
          target?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sub_milestones_milestone_id_fkey"
            columns: ["org_id", "milestone_id"]
            isOneToOne: false
            referencedRelation: "milestones"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "sub_milestones_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          done_at: string | null
          done_by: string | null
          due: string | null
          fields: Json
          id: string
          made_at: string
          made_by: string
          org_id: string
          owner_id: string
          reopened_at: string | null
          reopened_by: string | null
          state: string
          thread_id: string
          title: string
          type: string
        }
        Insert: {
          done_at?: string | null
          done_by?: string | null
          due?: string | null
          fields?: Json
          id?: string
          made_at?: string
          made_by: string
          org_id: string
          owner_id: string
          reopened_at?: string | null
          reopened_by?: string | null
          state?: string
          thread_id: string
          title: string
          type: string
        }
        Update: {
          done_at?: string | null
          done_by?: string | null
          due?: string | null
          fields?: Json
          id?: string
          made_at?: string
          made_by?: string
          org_id?: string
          owner_id?: string
          reopened_at?: string | null
          reopened_by?: string | null
          state?: string
          thread_id?: string
          title?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_done_by_fkey"
            columns: ["done_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_made_by_fkey"
            columns: ["made_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_reopened_by_fkey"
            columns: ["reopened_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      thread_assignees: {
        Row: {
          assigned_by: string | null
          created_at: string
          org_id: string
          thread_id: string
          user_id: string
        }
        Insert: {
          assigned_by?: string | null
          created_at?: string
          org_id: string
          thread_id: string
          user_id: string
        }
        Update: {
          assigned_by?: string | null
          created_at?: string
          org_id?: string
          thread_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_assignees_assigned_by_fkey"
            columns: ["assigned_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_assignees_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_assignees_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "thread_assignees_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_attachment_deletions: {
        Row: {
          attachment_id: string | null
          client_operation_id: string | null
          completed_at: string | null
          created_at: string
          id: string
          org_id: string
          project_id: string
          requested_by: string | null
          size_bytes: number
          storage_path: string
          thread_id: string
          uploaded_by: string | null
        }
        Insert: {
          attachment_id?: string | null
          client_operation_id?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          org_id: string
          project_id: string
          requested_by?: string | null
          size_bytes: number
          storage_path: string
          thread_id: string
          uploaded_by?: string | null
        }
        Update: {
          attachment_id?: string | null
          client_operation_id?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          org_id?: string
          project_id?: string
          requested_by?: string | null
          size_bytes?: number
          storage_path?: string
          thread_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "thread_attachment_deletions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_attachment_deletions_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_attachment_deletions_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_attachments: {
        Row: {
          client_operation_id: string | null
          created_at: string
          expires_at: string | null
          file_name: string
          id: string
          message_id: string | null
          mime_type: string
          org_id: string
          ready_at: string | null
          size_bytes: number
          status: string
          storage_path: string
          thread_id: string
          uploaded_by: string | null
        }
        Insert: {
          client_operation_id?: string | null
          created_at?: string
          expires_at?: string | null
          file_name: string
          id?: string
          message_id?: string | null
          mime_type?: string
          org_id: string
          ready_at?: string | null
          size_bytes?: number
          status?: string
          storage_path: string
          thread_id: string
          uploaded_by?: string | null
        }
        Update: {
          client_operation_id?: string | null
          created_at?: string
          expires_at?: string | null
          file_name?: string
          id?: string
          message_id?: string | null
          mime_type?: string
          org_id?: string
          ready_at?: string | null
          size_bytes?: number
          status?: string
          storage_path?: string
          thread_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "thread_attachments_message_fkey"
            columns: ["org_id", "thread_id", "message_id"]
            isOneToOne: false
            referencedRelation: "thread_messages"
            referencedColumns: ["org_id", "thread_id", "id"]
          },
          {
            foreignKeyName: "thread_attachments_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_attachments_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "thread_attachments_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_creation_receipts: {
        Row: {
          annotation_id: string | null
          created_at: string
          created_by: string
          dfm_pin_number: number | null
          message_id: string | null
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Insert: {
          annotation_id?: string | null
          created_at?: string
          created_by: string
          dfm_pin_number?: number | null
          message_id?: string | null
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Update: {
          annotation_id?: string | null
          created_at?: string
          created_by?: string
          dfm_pin_number?: number | null
          message_id?: string | null
          operation_id?: string
          org_id?: string
          payload_hash?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_creation_receipts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_creation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_deletion_receipts: {
        Row: {
          deleted_at: string
          deletion_items: Json
          operation_id: string
          org_id: string
          payload_hash: string
          project_id: string
          requested_by: string
          thread_id: string
        }
        Insert: {
          deleted_at?: string
          deletion_items?: Json
          operation_id: string
          org_id: string
          payload_hash: string
          project_id: string
          requested_by: string
          thread_id: string
        }
        Update: {
          deleted_at?: string
          deletion_items?: Json
          operation_id?: string
          org_id?: string
          payload_hash?: string
          project_id?: string
          requested_by?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_deletion_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_deletion_receipts_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_markup_batches: {
        Row: {
          annotation_id: string
          batch_id: string
          created_at: string
          created_by: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Insert: {
          annotation_id: string
          batch_id: string
          created_at?: string
          created_by: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Update: {
          annotation_id?: string
          batch_id?: string
          created_at?: string
          created_by?: string
          org_id?: string
          payload_hash?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_markup_batches_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_markup_batches_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_markup_delete_receipts: {
        Row: {
          annotation_id: string
          created_at: string
          created_by: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Insert: {
          annotation_id: string
          created_at?: string
          created_by: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Update: {
          annotation_id?: string
          created_at?: string
          created_by?: string
          operation_id?: string
          org_id?: string
          payload_hash?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_markup_delete_receipts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_markup_delete_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_markup_replace_receipts: {
        Row: {
          annotation_id: string
          created_at: string
          created_by: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Insert: {
          annotation_id: string
          created_at?: string
          created_by: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Update: {
          annotation_id?: string
          created_at?: string
          created_by?: string
          operation_id?: string
          org_id?: string
          payload_hash?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_markup_replace_receipts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_markup_replace_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_mentions: {
        Row: {
          cleared_at: string | null
          created_at: string
          created_by: string | null
          id: string
          mentioned_user_id: string
          message_id: string | null
          org_id: string
          thread_id: string
        }
        Insert: {
          cleared_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mentioned_user_id: string
          message_id?: string | null
          org_id: string
          thread_id: string
        }
        Update: {
          cleared_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mentioned_user_id?: string
          message_id?: string | null
          org_id?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_mentions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_mentions_mentioned_user_id_fkey"
            columns: ["mentioned_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_mentions_message_fkey"
            columns: ["org_id", "thread_id", "message_id"]
            isOneToOne: false
            referencedRelation: "thread_messages"
            referencedColumns: ["org_id", "thread_id", "id"]
          },
          {
            foreignKeyName: "thread_mentions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_mentions_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      thread_message_operation_receipts: {
        Row: {
          body: string
          created_at: string
          created_by: string
          message_created_at: string
          message_id: string
          message_type: Database["public"]["Enums"]["thread_message_type"]
          message_updated_at: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Insert: {
          body: string
          created_at?: string
          created_by: string
          message_created_at: string
          message_id: string
          message_type?: Database["public"]["Enums"]["thread_message_type"]
          message_updated_at: string
          operation_id: string
          org_id: string
          payload_hash: string
          thread_id: string
        }
        Update: {
          body?: string
          created_at?: string
          created_by?: string
          message_created_at?: string
          message_id?: string
          message_type?: Database["public"]["Enums"]["thread_message_type"]
          message_updated_at?: string
          operation_id?: string
          org_id?: string
          payload_hash?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_message_operation_receipts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_message_operation_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_messages: {
        Row: {
          activity: Json | null
          author_display_name: string | null
          author_id: string | null
          body: string
          created_at: string
          edited_at: string | null
          id: string
          message_type: Database["public"]["Enums"]["thread_message_type"]
          org_id: string
          thread_id: string
          updated_at: string
          visitor_id: string | null
        }
        Insert: {
          activity?: Json | null
          author_display_name?: string | null
          author_id?: string | null
          body: string
          created_at?: string
          edited_at?: string | null
          id?: string
          message_type?: Database["public"]["Enums"]["thread_message_type"]
          org_id: string
          thread_id: string
          updated_at?: string
          visitor_id?: string | null
        }
        Update: {
          activity?: Json | null
          author_display_name?: string | null
          author_id?: string | null
          body?: string
          created_at?: string
          edited_at?: string | null
          id?: string
          message_type?: Database["public"]["Enums"]["thread_message_type"]
          org_id?: string
          thread_id?: string
          updated_at?: string
          visitor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "thread_messages_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_messages_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_messages_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "thread_messages_visitor_fkey"
            columns: ["org_id", "visitor_id"]
            isOneToOne: false
            referencedRelation: "share_link_visitors"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      thread_reads: {
        Row: {
          last_read_at: string
          org_id: string
          thread_id: string
          user_id: string
        }
        Insert: {
          last_read_at?: string
          org_id: string
          thread_id: string
          user_id: string
        }
        Update: {
          last_read_at?: string
          org_id?: string
          thread_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_reads_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_reads_thread_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "thread_reads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      thread_title_changes: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          new_title: string
          old_title: string
          org_id: string
          project_id: string
          thread_id: string
        }
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_title: string
          old_title: string
          org_id: string
          project_id: string
          thread_id: string
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_title?: string
          old_title?: string
          org_id?: string
          project_id?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_title_changes_changed_by_fkey"
            columns: ["changed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_title_changes_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "thread_title_changes_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "thread_title_changes_thread_id_fkey"
            columns: ["org_id", "thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      threads: {
        Row: {
          archived_at: string | null
          archived_by: string | null
          author_display_name: string | null
          body: string
          body_edited_at: string | null
          body_edited_by_user_id: string | null
          body_editor_display_name: string | null
          born_as_task: boolean
          carry: boolean
          checkin_id: string | null
          client_operation_id: string | null
          closed_at: string | null
          created_at: string
          created_by: string | null
          draft_label: string | null
          file_version_id: string | null
          from_release_node_id: string | null
          id: string
          last_edited_at: string | null
          last_edited_by_user_id: string | null
          last_editor_display_name: string | null
          org_id: string
          outcome: string | null
          part_id: string | null
          pinned_file_version_id: string | null
          project_id: string | null
          quick_review_item_id: string | null
          release_node_id: string | null
          reopened: boolean
          resolved_at: string | null
          resolved_by: string | null
          review_session_id: string | null
          severity: string | null
          status: Database["public"]["Enums"]["thread_status"]
          thread_type: Database["public"]["Enums"]["thread_type"]
          title: string
          updated_at: string
          visitor_id: string | null
        }
        Insert: {
          archived_at?: string | null
          archived_by?: string | null
          author_display_name?: string | null
          body?: string
          body_edited_at?: string | null
          body_edited_by_user_id?: string | null
          body_editor_display_name?: string | null
          born_as_task?: boolean
          carry?: boolean
          checkin_id?: string | null
          client_operation_id?: string | null
          closed_at?: string | null
          created_at?: string
          created_by?: string | null
          draft_label?: string | null
          file_version_id?: string | null
          from_release_node_id?: string | null
          id?: string
          last_edited_at?: string | null
          last_edited_by_user_id?: string | null
          last_editor_display_name?: string | null
          org_id: string
          outcome?: string | null
          part_id?: string | null
          pinned_file_version_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          release_node_id?: string | null
          reopened?: boolean
          resolved_at?: string | null
          resolved_by?: string | null
          review_session_id?: string | null
          severity?: string | null
          status?: Database["public"]["Enums"]["thread_status"]
          thread_type?: Database["public"]["Enums"]["thread_type"]
          title: string
          updated_at?: string
          visitor_id?: string | null
        }
        Update: {
          archived_at?: string | null
          archived_by?: string | null
          author_display_name?: string | null
          body?: string
          body_edited_at?: string | null
          body_edited_by_user_id?: string | null
          body_editor_display_name?: string | null
          born_as_task?: boolean
          carry?: boolean
          checkin_id?: string | null
          client_operation_id?: string | null
          closed_at?: string | null
          created_at?: string
          created_by?: string | null
          draft_label?: string | null
          file_version_id?: string | null
          from_release_node_id?: string | null
          id?: string
          last_edited_at?: string | null
          last_edited_by_user_id?: string | null
          last_editor_display_name?: string | null
          org_id?: string
          outcome?: string | null
          part_id?: string | null
          pinned_file_version_id?: string | null
          project_id?: string | null
          quick_review_item_id?: string | null
          release_node_id?: string | null
          reopened?: boolean
          resolved_at?: string | null
          resolved_by?: string | null
          review_session_id?: string | null
          severity?: string | null
          status?: Database["public"]["Enums"]["thread_status"]
          thread_type?: Database["public"]["Enums"]["thread_type"]
          title?: string
          updated_at?: string
          visitor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "threads_checkin_id_fkey"
            columns: ["org_id", "checkin_id"]
            isOneToOne: false
            referencedRelation: "checkins"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "threads_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_from_release_node_fkey"
            columns: ["org_id", "from_release_node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "threads_part_id_fkey"
            columns: ["org_id", "part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_pinned_file_version_fkey"
            columns: ["org_id", "pinned_file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_quick_review_item_fkey"
            columns: ["org_id", "quick_review_item_id"]
            isOneToOne: false
            referencedRelation: "quick_review_items"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_release_node_fkey"
            columns: ["org_id", "release_node_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "threads_review_session_id_fkey"
            columns: ["org_id", "review_session_id"]
            isOneToOne: false
            referencedRelation: "review_sessions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "threads_visitor_fkey"
            columns: ["org_id", "visitor_id"]
            isOneToOne: false
            referencedRelation: "share_link_visitors"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
      uprev_approvers: {
        Row: {
          added_at: string
          answer: string | null
          answer_note: string | null
          answered_at: string | null
          org_id: string
          request_id: string
          user_id: string
        }
        Insert: {
          added_at?: string
          answer?: string | null
          answer_note?: string | null
          answered_at?: string | null
          org_id: string
          request_id: string
          user_id: string
        }
        Update: {
          added_at?: string
          answer?: string | null
          answer_note?: string | null
          answered_at?: string | null
          org_id?: string
          request_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "uprev_approvers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "uprev_approvers_request_fkey"
            columns: ["org_id", "request_id"]
            isOneToOne: false
            referencedRelation: "uprev_requests"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "uprev_approvers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      uprev_requests: {
        Row: {
          closed_at: string | null
          closed_by: string | null
          draft_id: string
          id: string
          note: string
          org_id: string
          part_id: string
          project_id: string
          released_node_id: string | null
          sent_at: string
          sent_by: string
          state: string
          target_revision_number: number
        }
        Insert: {
          closed_at?: string | null
          closed_by?: string | null
          draft_id: string
          id?: string
          note: string
          org_id: string
          part_id: string
          project_id: string
          released_node_id?: string | null
          sent_at?: string
          sent_by: string
          state?: string
          target_revision_number: number
        }
        Update: {
          closed_at?: string | null
          closed_by?: string | null
          draft_id?: string
          id?: string
          note?: string
          org_id?: string
          part_id?: string
          project_id?: string
          released_node_id?: string | null
          sent_at?: string
          sent_by?: string
          state?: string
          target_revision_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "uprev_requests_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "uprev_requests_draft_fkey"
            columns: ["org_id", "draft_id"]
            isOneToOne: false
            referencedRelation: "drafts"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "uprev_requests_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "uprev_requests_part_fkey"
            columns: ["org_id", "part_id", "project_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["org_id", "id", "project_id"]
          },
          {
            foreignKeyName: "uprev_requests_project_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "uprev_requests_released_node_fkey"
            columns: ["released_node_id", "part_id"]
            isOneToOne: false
            referencedRelation: "nodes"
            referencedColumns: ["id", "part_id"]
          },
          {
            foreignKeyName: "uprev_requests_sent_by_fkey"
            columns: ["sent_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      version_command_receipts: {
        Row: {
          actor_user_id: string
          command_kind: string
          created_at: string
          idempotency_key: string
          operation_id: string
          org_id: string
          project_id: string
          request_hash: string
          result: Json
        }
        Insert: {
          actor_user_id: string
          command_kind: string
          created_at?: string
          idempotency_key: string
          operation_id: string
          org_id: string
          project_id: string
          request_hash: string
          result: Json
        }
        Update: {
          actor_user_id?: string
          command_kind?: string
          created_at?: string
          idempotency_key?: string
          operation_id?: string
          org_id?: string
          project_id?: string
          request_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "version_command_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      version_snapshots: {
        Row: {
          created_at: string
          file_id: string
          file_version_id: string
          id: string
          org_id: string
          project_id: string
          snapshot_id: string
          triggered_by_version_id: string
        }
        Insert: {
          created_at?: string
          file_id: string
          file_version_id: string
          id?: string
          org_id: string
          project_id: string
          snapshot_id: string
          triggered_by_version_id: string
        }
        Update: {
          created_at?: string
          file_id?: string
          file_version_id?: string
          id?: string
          org_id?: string
          project_id?: string
          snapshot_id?: string
          triggered_by_version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "version_snapshots_file_id_fkey"
            columns: ["org_id", "file_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "version_snapshots_file_version_id_fkey"
            columns: ["org_id", "file_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "version_snapshots_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "version_snapshots_project_id_fkey"
            columns: ["org_id", "project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["org_id", "id"]
          },
          {
            foreignKeyName: "version_snapshots_triggered_by_version_id_fkey"
            columns: ["org_id", "triggered_by_version_id"]
            isOneToOne: false
            referencedRelation: "file_versions"
            referencedColumns: ["org_id", "id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      append_domain_event: {
        Args: {
          p_actor_user_id: string
          p_aggregate_id: string
          p_aggregate_type: string
          p_dedupe_key: string
          p_event_type: string
          p_occurred_at: string
          p_operation_id: string
          p_organization_id: string
          p_payload: Json
          p_project_id: string
          p_scope_kind: string
          p_subject_user_id: string
          p_tenant_org_id?: string
        }
        Returns: string
      }
      append_project_audit_event: {
        Args: {
          p_actor_user_id?: string
          p_correlation_id?: string
          p_event_at?: string
          p_initiated_by_user_id?: string
          p_metadata?: Json
          p_payload_hash?: string
          p_project_id: string
          p_request_id?: string
          p_source_event_type: string
          p_source_row_id: string
          p_source_table: string
        }
        Returns: string
      }
      assert_review_session_accepts_participant_mutations: {
        Args: { p_review_session_id: string }
        Returns: undefined
      }
      audit_deterministic_uuid: { Args: { p_value: string }; Returns: string }
      can_read_profile: { Args: { p_target_user: string }; Returns: boolean }
      current_report_worker_project_id: { Args: never; Returns: string }
      processing_file_version_project_id: {
        Args: { p_file_version_id: string }
        Returns: string
      }
      processing_resolve_artifact_scope: {
        Args: { p_artifact_id: string }
        Returns: {
          artifact_id: string
          file_version_id: string
          project_id: string
          storage_path: string
        }[]
      }
      processing_resolve_job_scope: {
        Args: { p_job_id: string }
        Returns: {
          file_version_id: string
          job_id: string
          project_id: string
        }[]
      }
      processing_resolve_source: {
        Args: { p_file_version_id: string }
        Returns: {
          file_id: string
          file_version_id: string
          project_id: string
          storage_path: string
        }[]
      }
      project_membership_kind: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Database["public"]["Enums"]["participant_kind"]
      }
      review_session_accepts_participant_mutations: {
        Args: { p_review_session_id: string }
        Returns: boolean
      }
      snapshot_project_actor_context: {
        Args: { p_actor_user_id: string; p_project_id: string }
        Returns: Json
      }
    }
    Enums: {
      annotation_category:
        | "tolerance"
        | "material"
        | "surface"
        | "geometry"
        | "assembly"
        | "structural"
        | "electrical"
        | "cost"
        | "general"
      annotation_shape:
        | "pin"
        | "arrow"
        | "rect"
        | "circle"
        | "freehand"
        | "text"
        | "gdt"
        | "pin_3d"
      document_category: "Engineering" | "Quality" | "Commercial"
      document_status: "Draft" | "Shared" | "In Review" | "Signed"
      fai_decision: "pass" | "fail" | "pass_with_deviation" | "pass_with_waiver"
      fai_status: "draft" | "submitted" | "approved" | "rejected" | "superseded"
      file_type: "pdf" | "image" | "cad" | "other"
      invite_status: "pending" | "accepted" | "expired" | "revoked"
      issue_priority: "low" | "medium" | "high" | "critical"
      milestone_code:
        | "EVT"
        | "DFM"
        | "PT"
        | "GS"
        | "TL"
        | "HVM"
        | "DVT"
        | "TOOL"
        | "PVT"
        | "MP"
        | "FVT"
      milestone_status: "completed" | "active" | "upcoming"
      participant_kind: "internal" | "external"
      processing_job_status: "queued" | "processing" | "ready" | "failed"
      project_status: "active" | "archived" | "creating"
      quick_review_state: "unassigned" | "assigned" | "expired" | "deleted"
      report_run_status:
        | "queued"
        | "building_payload"
        | "generating_ai"
        | "validating_ai"
        | "persisting"
        | "succeeded"
        | "failed"
      report_type: "review_cycle" | "project_timeline"
      review_decision_outcome:
        | "accepted"
        | "modifications_requested"
        | "rejected"
      review_participant_role: "reviewer" | "watcher"
      review_session_status: "draft" | "open" | "in_review" | "closed"
      sub_milestone_status: "completed" | "in_progress" | "upcoming"
      thread_message_type: "comment" | "system" | "decision"
      thread_status: "open" | "in_progress" | "resolved" | "closed"
      thread_type:
        | "issue"
        | "question"
        | "signoff_request"
        | "design_question"
        | "note"
        | "finding"
        | "blocker"
    }
    CompositeTypes: {
      finalized_draft: {
        project_id: string | null
        file_id: string | null
        storage_path: string | null
      }
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      annotation_category: [
        "tolerance",
        "material",
        "surface",
        "geometry",
        "assembly",
        "structural",
        "electrical",
        "cost",
        "general",
      ],
      annotation_shape: [
        "pin",
        "arrow",
        "rect",
        "circle",
        "freehand",
        "text",
        "gdt",
        "pin_3d",
      ],
      document_category: ["Engineering", "Quality", "Commercial"],
      document_status: ["Draft", "Shared", "In Review", "Signed"],
      fai_decision: ["pass", "fail", "pass_with_deviation", "pass_with_waiver"],
      fai_status: ["draft", "submitted", "approved", "rejected", "superseded"],
      file_type: ["pdf", "image", "cad", "other"],
      invite_status: ["pending", "accepted", "expired", "revoked"],
      issue_priority: ["low", "medium", "high", "critical"],
      milestone_code: [
        "EVT",
        "DFM",
        "PT",
        "GS",
        "TL",
        "HVM",
        "DVT",
        "TOOL",
        "PVT",
        "MP",
        "FVT",
      ],
      milestone_status: ["completed", "active", "upcoming"],
      participant_kind: ["internal", "external"],
      processing_job_status: ["queued", "processing", "ready", "failed"],
      project_status: ["active", "archived", "creating"],
      quick_review_state: ["unassigned", "assigned", "expired", "deleted"],
      report_run_status: [
        "queued",
        "building_payload",
        "generating_ai",
        "validating_ai",
        "persisting",
        "succeeded",
        "failed",
      ],
      report_type: ["review_cycle", "project_timeline"],
      review_decision_outcome: [
        "accepted",
        "modifications_requested",
        "rejected",
      ],
      review_participant_role: ["reviewer", "watcher"],
      review_session_status: ["draft", "open", "in_review", "closed"],
      sub_milestone_status: ["completed", "in_progress", "upcoming"],
      thread_message_type: ["comment", "system", "decision"],
      thread_status: ["open", "in_progress", "resolved", "closed"],
      thread_type: [
        "issue",
        "question",
        "signoff_request",
        "design_question",
        "note",
        "finding",
        "blocker",
      ],
    },
  },
} as const

