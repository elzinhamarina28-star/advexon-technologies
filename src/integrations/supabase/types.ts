export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      ai_requests: {
        Row: {
          agent_id: string | null
          company_id: string
          created_at: string
          fingerprint: string
          period_start: string
          reply: string | null
          request_id: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          agent_id?: string | null
          company_id: string
          created_at?: string
          fingerprint: string
          period_start?: string
          reply?: string | null
          request_id: string
          status?: string
          user_id: string
        }
        Update: {
          agent_id?: string | null
          company_id?: string
          created_at?: string
          fingerprint?: string
          period_start?: string
          reply?: string | null
          request_id?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_requests_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      billing_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          payload: NonNullable<Json>
          processed_at: string | null
          provider: string
          provider_event_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          payload: NonNullable<Json>
          processed_at?: string | null
          provider: string
          provider_event_id: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          payload?: NonNullable<Json>
          processed_at?: string | null
          provider?: string
          provider_event_id?: string
          user_id?: string | null
        }
        Relationships: []
      }
      companies: {
        Row: {
          created_at: string
          created_by: string
          id: string
          name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          id?: string
          name?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      company_members: {
        Row: {
          company_id: string
          created_at: string
          role: Database["public"]["Enums"]["company_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          role?: Database["public"]["Enums"]["company_role"]
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          role?: Database["public"]["Enums"]["company_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      diagnostics: {
        Row: {
          answers: NonNullable<Json>
          categories: NonNullable<Json>
          classification: string
          company_id: string | null
          created_at: string
          first_agent: string
          id: string
          score: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          answers: NonNullable<Json>
          categories: NonNullable<Json>
          classification: string
          company_id?: string | null
          created_at?: string
          first_agent: string
          id?: string
          score: number
          user_id: string
        }
        Update: {
          answers?: NonNullable<Json>
          categories?: NonNullable<Json>
          classification?: string
          company_id?: string | null
          created_at?: string
          first_agent?: string
          id?: string
          score?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "diagnostics_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      internal_test_accounts: {
        Row: {
          enabled: boolean
          plan_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          plan_id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          enabled?: boolean
          plan_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      opportunities: {
        Row: {
          company_id: string
          contact: string | null
          created_at: string
          id: string
          name: string
          next_action: string | null
          stage: string
          updated_at: string
          user_id: string
          value: number | null
        }
        ComputedFields: never
        Insert: {
          company_id?: string | null
          contact?: string | null
          created_at?: string
          id?: string
          name: string
          next_action?: string | null
          stage?: string
          updated_at?: string
          user_id: string
          value?: number | null
        }
        Update: {
          company_id?: string | null
          contact?: string | null
          created_at?: string
          id?: string
          name?: string
          next_action?: string | null
          stage?: string
          updated_at?: string
          user_id?: string
          value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "opportunities_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      plan_limits: {
        Row: {
          agent_limit: number | null
          contact_limit: number | null
          display_order: number
          id: string
          monthly_ai_interactions: number
          name: string
          user_limit: number
        }
        ComputedFields: never
        Insert: {
          agent_limit?: number | null
          contact_limit?: number | null
          display_order: number
          id: string
          monthly_ai_interactions: number
          name: string
          user_limit: number
        }
        Update: {
          agent_limit?: number | null
          contact_limit?: number | null
          display_order?: number
          id?: string
          monthly_ai_interactions?: number
          name?: string
          user_limit?: number
        }
        Relationships: []
      }
      profiles: {
        Row: {
          company_name: string | null
          created_at: string
          email_notifications: boolean
          full_name: string | null
          id: string
          main_goal: string | null
          onboarded: boolean
          segment: string | null
          team_size: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_name?: string | null
          created_at?: string
          email_notifications?: boolean
          full_name?: string | null
          id: string
          main_goal?: string | null
          onboarded?: boolean
          segment?: string | null
          team_size?: string | null
          updated_at?: string
        }
        Update: {
          company_name?: string | null
          created_at?: string
          email_notifications?: boolean
          full_name?: string | null
          id?: string
          main_goal?: string | null
          onboarded?: boolean
          segment?: string | null
          team_size?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      subscriptions: {
        Row: {
          company_id: string
          current_period_end: string | null
          plan_id: string
          provider: string | null
          provider_customer_id: string | null
          provider_order_id: string | null
          provider_subscription_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          current_period_end?: string | null
          plan_id?: string
          provider?: string | null
          provider_customer_id?: string | null
          provider_order_id?: string | null
          provider_subscription_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          company_id?: string
          current_period_end?: string | null
          plan_id?: string
          provider?: string | null
          provider_customer_id?: string | null
          provider_order_id?: string | null
          provider_subscription_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_plan_limit_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plan_limits"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          company_id: string
          created_at: string
          done: boolean
          due_date: string | null
          id: string
          title: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id?: string | null
          created_at?: string
          done?: boolean
          due_date?: string | null
          id?: string
          title: string
          user_id: string
        }
        Update: {
          company_id?: string | null
          created_at?: string
          done?: boolean
          due_date?: string | null
          id?: string
          title?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_channels: {
        Row: {
          access_token_ciphertext: string | null
          ai_enabled: boolean
          connected_at: string | null
          connection_error: string | null
          disconnected_at: string | null
          token_expires_at: string | null
          business_address: string
          business_hours: string
          company_id: string
          display_phone: string | null
          handoff_message: string
          knowledge_base: string
          phone_number_id: string | null
          prompt: string
          status: string
          updated_at: string
          waba_id: string | null
        }
        ComputedFields: never
        Insert: {
          access_token_ciphertext?: string | null
          ai_enabled?: boolean
          connected_at?: string | null
          connection_error?: string | null
          disconnected_at?: string | null
          token_expires_at?: string | null
          business_address?: string
          business_hours?: string
          company_id: string
          display_phone?: string | null
          handoff_message?: string
          knowledge_base?: string
          phone_number_id?: string | null
          prompt?: string
          status?: string
          updated_at?: string
          waba_id?: string | null
        }
        Update: {
          access_token_ciphertext?: string | null
          ai_enabled?: boolean
          connected_at?: string | null
          connection_error?: string | null
          disconnected_at?: string | null
          token_expires_at?: string | null
          business_address?: string
          business_hours?: string
          company_id?: string
          display_phone?: string | null
          handoff_message?: string
          knowledge_base?: string
          phone_number_id?: string | null
          prompt?: string
          status?: string
          updated_at?: string
          waba_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "wa_channels_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_contacts: {
        Row: {
          company_id: string
          created_at: string
          id: string
          name: string | null
          wa_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          name?: string | null
          wa_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          name?: string | null
          wa_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wa_contacts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_conversations: {
        Row: {
          ai_paused: boolean
          company_id: string
          contact_id: string
          created_at: string
          id: string
          last_inbound_at: string | null
          last_message_at: string
        }
        ComputedFields: never
        Insert: {
          ai_paused?: boolean
          company_id: string
          contact_id: string
          created_at?: string
          id?: string
          last_inbound_at?: string | null
          last_message_at?: string
        }
        Update: {
          ai_paused?: boolean
          company_id?: string
          contact_id?: string
          created_at?: string
          id?: string
          last_inbound_at?: string | null
          last_message_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wa_conversations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wa_conversations_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "wa_contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_messages: {
        Row: {
          body: string
          company_id: string
          conversation_id: string
          created_at: string
          delivery_error: string | null
          delivery_status: string | null
          delivery_updated_at: string | null
          provider_message_id: string | null
          direction: string
          external_id: string | null
          id: string
          sender: string
        }
        ComputedFields: never
        Insert: {
          body: string
          company_id: string
          conversation_id: string
          created_at?: string
          delivery_error?: string | null
          delivery_status?: string | null
          delivery_updated_at?: string | null
          provider_message_id?: string | null
          direction: string
          external_id?: string | null
          id?: string
          sender: string
        }
        Update: {
          body?: string
          company_id?: string
          conversation_id?: string
          created_at?: string
          delivery_error?: string | null
          delivery_status?: string | null
          delivery_updated_at?: string | null
          provider_message_id?: string | null
          direction?: string
          external_id?: string | null
          id?: string
          sender?: string
        }
        Relationships: [
          {
            foreignKeyName: "wa_messages_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wa_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "wa_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      company_whatsapp_access: { Args: { _company: string }; Returns: Json }
      ensure_company_for: { Args: { _user: string }; Returns: string }
      get_account_plan_usage: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_effective_subscription: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      has_company_role: {
        Args: {
          _company: string
          _role: Database["public"]["Enums"]["company_role"]
        }
        Returns: boolean
      }
      has_operational_access: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      is_company_member: { Args: { _company: string }; Returns: boolean }
      my_company_id: { Args: Record<PropertyKey, never>; Returns: string }
      process_kiwify_webhook: { Args: { command: Json }; Returns: Json }
      reserve_ai_interaction: {
        Args: {
          agent_id?: string | null
          content_hash: string
          request_key: string
        }
        Returns: Json
      }
      reserve_whatsapp_ai_interaction: {
        Args: { _company: string; request_key: string; content_hash: string }
        Returns: Json
      }
      set_internal_test_plan: { Args: { selected_plan: string }; Returns: Json }
    }
    Enums: {
      company_role: "owner" | "agent"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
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
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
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
      company_role: ["owner", "agent"],
    },
  },
} as const
