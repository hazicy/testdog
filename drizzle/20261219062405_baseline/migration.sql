CREATE TABLE "auth_accounts" (
	"id" text PRIMARY KEY,
	"userId" text NOT NULL,
	"accountId" text NOT NULL,
	"providerId" text NOT NULL,
	"accessToken" text,
	"refreshToken" text,
	"idToken" text,
	"accessTokenExpiresAt" timestamp,
	"refreshTokenExpiresAt" timestamp,
	"scope" text,
	"password" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" text PRIMARY KEY,
	"token" text NOT NULL UNIQUE,
	"userId" text NOT NULL,
	"expiresAt" timestamp NOT NULL,
	"ipAddress" text,
	"userAgent" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_users" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"emailVerified" boolean DEFAULT false NOT NULL,
	"image" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_verifications" (
	"id" text PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expiresAt" timestamp NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_builds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"platform" text NOT NULL,
	"appId" text NOT NULL,
	"sha256" text NOT NULL,
	"path" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_builds_platform_check" CHECK ("platform" in ('android','ios'))
);
--> statement-breakpoint
CREATE TABLE "automation_resources" (
	"id" text PRIMARY KEY,
	"hostId" text NOT NULL,
	"platform" text NOT NULL,
	"profileId" text NOT NULL,
	"deviceId" text,
	"status" text DEFAULT 'available' NOT NULL,
	"owner" text,
	"runId" uuid,
	"fencingToken" integer DEFAULT 0 NOT NULL,
	"leaseUntil" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "automation_resources_platform_check" CHECK ("platform" in ('web','android','ios')),
	CONSTRAINT "automation_resource_status_check" CHECK ("status" in ('available','busy','quarantined'))
);
--> statement-breakpoint
CREATE TABLE "automation_run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"runId" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"sequence" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"message" text NOT NULL,
	CONSTRAINT "automation_event_sequence_check" CHECK ("sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "browser_provider_integrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"provider" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"encryptedConfig" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"issueId" uuid NOT NULL,
	"runId" uuid NOT NULL,
	"stepId" uuid,
	"snapshot" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"issueId" uuid NOT NULL,
	"occurrenceId" uuid NOT NULL,
	"runId" uuid NOT NULL UNIQUE,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"closeReason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issues_status_check" CHECK ("status" in ('open','in_progress','pending_verification','closed')),
	CONSTRAINT "issues_severity_check" CHECK ("severity" in ('critical','high','medium','low')),
	CONSTRAINT "issues_close_reason_check" CHECK (("status" = 'closed' and "closeReason" is not null and "closeReason" in ('fixed','dismissed','duplicate','unreproducible')) or ("status" <> 'closed' and "closeReason" is null))
);
--> statement-breakpoint
CREATE TABLE "model_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"runId" uuid NOT NULL,
	"startedAt" timestamp with time zone NOT NULL,
	"durationMs" integer NOT NULL,
	"model" text NOT NULL,
	"status" text NOT NULL,
	"retryCount" integer NOT NULL,
	"failedAttempts" integer NOT NULL,
	"inputTokens" integer,
	"outputTokens" integer,
	"errorCode" text,
	"trace" jsonb,
	CONSTRAINT "model_calls_status_check" CHECK ("status" in ('passed','failed','cancelled','timeout')),
	CONSTRAINT "model_calls_metrics_check" CHECK ("durationMs" >= 0 and "retryCount" >= 0 and "failedAttempts" >= 0 and ("inputTokens" is null or "inputTokens" >= 0) and ("outputTokens" is null or "outputTokens" >= 0))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"integrationId" uuid NOT NULL,
	"integrationVersion" integer NOT NULL,
	"eventId" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lastError" text,
	"leaseToken" uuid,
	"leaseUntil" timestamp with time zone,
	"nextAttemptAt" timestamp with time zone DEFAULT now() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"sentAt" timestamp with time zone,
	CONSTRAINT "notification_deliveries_attempts_check" CHECK ("attempts" >= 0),
	CONSTRAINT "notification_deliveries_status_check" CHECK ("status" in ('pending','sending','sent','failed','skipped'))
);
--> statement-breakpoint
CREATE TABLE "notification_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"sourceKey" text NOT NULL UNIQUE,
	"eventType" text NOT NULL,
	"payload" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_integrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"events" jsonb DEFAULT '[]' NOT NULL,
	"encryptedConfig" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_integrations_channel_check" CHECK ("channel" in ('feishu','email'))
);
--> statement-breakpoint
CREATE TABLE "plugin_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"pluginId" text NOT NULL,
	"config" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "realtime_outbox" (
	"workspaceId" uuid NOT NULL,
	"id" bigserial PRIMARY KEY,
	"runId" uuid,
	"revision" integer,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"summary" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"publishedAt" timestamp with time zone,
	"claimToken" uuid,
	"claimUntil" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "recording_versions" (
	"schemaVersion" integer DEFAULT 1 NOT NULL,
	"platform" text DEFAULT 'web' NOT NULL,
	"targetSnapshot" jsonb,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"runId" uuid NOT NULL,
	"code" text NOT NULL,
	"steps" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recording_versions_platform_check" CHECK ("platform" in ('web','android','ios')),
	CONSTRAINT "recording_versions_schema_version_check" CHECK ("schemaVersion" > 0)
);
--> statement-breakpoint
CREATE TABLE "run_artifacts" (
	"id" uuid PRIMARY KEY,
	"runId" uuid NOT NULL,
	"stepId" uuid,
	"kind" text NOT NULL,
	"stage" text NOT NULL,
	"pageId" text NOT NULL,
	"pageUrl" text NOT NULL,
	"capturedAt" timestamp with time zone NOT NULL,
	"elapsedMs" integer NOT NULL,
	"surface" jsonb,
	"producer" text,
	"format" text,
	"path" text NOT NULL,
	"contentType" text NOT NULL,
	"size" integer NOT NULL,
	CONSTRAINT "run_artifacts_kind_check" CHECK ("kind" in ('screenshot','video','trace')),
	CONSTRAINT "run_artifacts_stage_check" CHECK ("stage" in ('before','after','live','final')),
	CONSTRAINT "run_artifacts_size_check" CHECK ("size" >= 0 and "elapsedMs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "run_browser_logs" (
	"id" uuid PRIMARY KEY,
	"runId" uuid NOT NULL,
	"sequence" bigserial,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_detail_versions" (
	"runId" uuid PRIMARY KEY,
	"version" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_steps" (
	"id" uuid PRIMARY KEY,
	"runId" uuid NOT NULL,
	"surface" jsonb,
	"observationRevision" integer,
	"modelCallId" uuid,
	"toolCallId" text,
	"sequence" integer NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"startedAt" timestamp with time zone NOT NULL,
	"finishedAt" timestamp with time zone,
	"durationMs" integer,
	"pageId" text NOT NULL,
	"pageUrl" text NOT NULL,
	"planNodeId" text,
	"action" jsonb,
	"assertion" jsonb,
	"platformAssertion" jsonb,
	"condition" text,
	"decision" boolean,
	"evidence" text,
	"error" text,
	"replayable" boolean DEFAULT true NOT NULL,
	CONSTRAINT "run_steps_duration_check" CHECK ("durationMs" is null or "durationMs" >= 0),
	CONSTRAINT "run_steps_sequence_check" CHECK ("sequence" > 0),
	CONSTRAINT "run_steps_status_check" CHECK ("status" in ('running','passed','failed')),
	CONSTRAINT "run_steps_kind_check" CHECK ("kind" in ('navigate','action','assertion','wait','branch'))
);
--> statement-breakpoint
CREATE TABLE "submission_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"key" uuid NOT NULL,
	"workspaceId" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"response" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suite_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"suiteId" uuid,
	"name" text NOT NULL,
	"total" integer NOT NULL,
	"cancelRequested" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suite_runs_total_check" CHECK ("total" > 0)
);
--> statement-breakpoint
CREATE TABLE "test_cases" (
	"workspaceId" uuid NOT NULL,
	"folderId" uuid,
	"folderPosition" integer DEFAULT 0 NOT NULL,
	"target" jsonb NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"plan" jsonb,
	"tags" jsonb DEFAULT '[]' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_runs" (
	"workspaceId" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"testId" uuid,
	"recordingVersionId" uuid,
	"recordingSteps" jsonb,
	"targetSnapshot" jsonb NOT NULL,
	"environmentSnapshot" jsonb,
	"replayEnvironmentSnapshot" jsonb,
	"capabilities" jsonb,
	"evidenceComplete" boolean DEFAULT true NOT NULL,
	"sourceRunId" uuid,
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"mode" text DEFAULT 'record' NOT NULL,
	"status" text NOT NULL,
	"plan" jsonb,
	"replayable" boolean DEFAULT false NOT NULL,
	"cancelRequested" boolean DEFAULT false NOT NULL,
	"workerId" text,
	"resourceId" text,
	"batchId" uuid,
	"attempt" integer DEFAULT 1 NOT NULL,
	"fencingToken" integer DEFAULT 0 NOT NULL,
	"leaseUntil" timestamp with time zone,
	"queuedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"errorCode" text,
	"realtimeRevision" integer DEFAULT 0 NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"finishedAt" timestamp with time zone,
	"durationMs" integer,
	"error" text,
	CONSTRAINT "test_runs_status_check" CHECK ("status" in ('queued','preparing','running','finalizing','passed','failed','cancelled')),
	CONSTRAINT "test_runs_mode_check" CHECK ("mode" in ('record','replay')),
	CONSTRAINT "test_runs_duration_check" CHECK ("durationMs" is null or "durationMs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "test_suites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"parentId" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"email" text NOT NULL,
	"tokenHash" text NOT NULL UNIQUE,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"workspaceId" uuid NOT NULL,
	"userId" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "workspace_members_role_check" CHECK ("role" in ('admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"kind" text DEFAULT 'team' NOT NULL,
	"ownerUserId" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_kind_check" CHECK ("kind" in ('personal','team'))
);
--> statement-breakpoint
CREATE INDEX "auth_accounts_user_idx" ON "auth_accounts" ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_accounts_provider_idx" ON "auth_accounts" ("providerId","accountId");--> statement-breakpoint
CREATE INDEX "auth_sessions_user_idx" ON "auth_sessions" ("userId");--> statement-breakpoint
CREATE INDEX "auth_verifications_identifier_idx" ON "auth_verifications" ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_resource_device_unique" ON "automation_resources" ("hostId","platform","deviceId");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_event_sequence_unique" ON "automation_run_events" ("runId","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "browser_provider_integrations_workspace_idx" ON "browser_provider_integrations" ("workspaceId","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "browser_provider_integrations_active_workspace_idx" ON "browser_provider_integrations" ("workspaceId") WHERE "enabled" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_occurrences_source_idx" ON "issue_occurrences" ("issueId","runId","stepId");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_occurrences_run_idx" ON "issue_occurrences" ("issueId","runId") WHERE "stepId" is null;--> statement-breakpoint
CREATE INDEX "issue_occurrences_issue_idx" ON "issue_occurrences" ("issueId","createdAt");--> statement-breakpoint
CREATE INDEX "issue_occurrences_run_step_idx" ON "issue_occurrences" ("runId","stepId");--> statement-breakpoint
CREATE INDEX "issue_occurrences_step_idx" ON "issue_occurrences" ("stepId");--> statement-breakpoint
CREATE INDEX "issue_verifications_issue_idx" ON "issue_verifications" ("issueId","createdAt");--> statement-breakpoint
CREATE INDEX "issue_verifications_occurrence_idx" ON "issue_verifications" ("occurrenceId");--> statement-breakpoint
CREATE INDEX "issues_workspace_updated_idx" ON "issues" ("workspaceId","updatedAt","id");--> statement-breakpoint
CREATE INDEX "model_calls_run_idx" ON "model_calls" ("runId","startedAt","id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_event_idx" ON "notification_deliveries" ("integrationId","eventId");--> statement-breakpoint
CREATE INDEX "notification_deliveries_due_idx" ON "notification_deliveries" ("status","nextAttemptAt");--> statement-breakpoint
CREATE INDEX "notification_deliveries_event_id_idx" ON "notification_deliveries" ("eventId");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_integrations_workspace_idx" ON "notification_integrations" ("workspaceId","channel");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_settings_workspace_idx" ON "plugin_settings" ("workspaceId","pluginId");--> statement-breakpoint
CREATE INDEX "realtime_outbox_workspace_summary_idx" ON "realtime_outbox" ("workspaceId","id") WHERE "summary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "realtime_outbox_run_revision_idx" ON "realtime_outbox" ("runId","revision");--> statement-breakpoint
CREATE INDEX "realtime_outbox_pending_idx" ON "realtime_outbox" ("id") WHERE "publishedAt" is null;--> statement-breakpoint
CREATE INDEX "recording_versions_run_idx" ON "recording_versions" ("runId","createdAt","id");--> statement-breakpoint
CREATE INDEX "run_artifacts_timeline_idx" ON "run_artifacts" ("runId","elapsedMs","capturedAt","id");--> statement-breakpoint
CREATE INDEX "run_artifacts_step_idx" ON "run_artifacts" ("stepId");--> statement-breakpoint
CREATE INDEX "run_browser_logs_run_sequence_idx" ON "run_browser_logs" ("runId","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "run_steps_sequence_idx" ON "run_steps" ("runId","sequence");--> statement-breakpoint
CREATE INDEX "run_steps_model_call_idx" ON "run_steps" ("modelCallId");--> statement-breakpoint
CREATE UNIQUE INDEX "submission_requests_workspace_key_idx" ON "submission_requests" ("workspaceId","key");--> statement-breakpoint
CREATE INDEX "suite_runs_workspace_created_idx" ON "suite_runs" ("workspaceId","createdAt","id");--> statement-breakpoint
CREATE INDEX "suite_runs_suite_created_idx" ON "suite_runs" ("suiteId","createdAt","id");--> statement-breakpoint
CREATE INDEX "test_cases_workspace_updated_idx" ON "test_cases" ("workspaceId","updatedAt","id");--> statement-breakpoint
CREATE INDEX "test_cases_folder_idx" ON "test_cases" ("folderId","folderPosition");--> statement-breakpoint
CREATE INDEX "test_runs_workspace_started_idx" ON "test_runs" ("workspaceId","startedAt","id");--> statement-breakpoint
CREATE INDEX "test_runs_started_idx" ON "test_runs" ("startedAt","id");--> statement-breakpoint
CREATE INDEX "test_runs_batch_idx" ON "test_runs" ("batchId");--> statement-breakpoint
CREATE INDEX "test_runs_source_idx" ON "test_runs" ("sourceRunId");--> statement-breakpoint
CREATE INDEX "test_runs_recording_version_idx" ON "test_runs" ("recordingVersionId");--> statement-breakpoint
CREATE INDEX "test_runs_case_idx" ON "test_runs" ("testId","startedAt","id");--> statement-breakpoint
CREATE INDEX "test_runs_status_started_idx" ON "test_runs" ("status","startedAt","id");--> statement-breakpoint
CREATE INDEX "test_runs_active_lease_idx" ON "test_runs" ("leaseUntil") WHERE "status" in ('preparing','running','finalizing');--> statement-breakpoint
CREATE INDEX "test_runs_queued_at_idx" ON "test_runs" ("queuedAt") WHERE "status" = 'queued';--> statement-breakpoint
CREATE INDEX "test_suites_parent_idx" ON "test_suites" ("parentId","position");--> statement-breakpoint
CREATE INDEX "test_suites_workspace_updated_idx" ON "test_suites" ("workspaceId","updatedAt","id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invitations_workspace_email_idx" ON "workspace_invitations" ("workspaceId","email");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_members_workspace_user_idx" ON "workspace_members" ("workspaceId","userId");--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "workspace_members" ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_personal_owner_idx" ON "workspaces" ("ownerUserId") WHERE "kind" = 'personal' and "ownerUserId" is not null;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_userId_auth_users_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_userId_auth_users_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_resources" ADD CONSTRAINT "automation_resources_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "automation_run_events" ADD CONSTRAINT "automation_run_events_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "browser_provider_integrations" ADD CONSTRAINT "browser_provider_integrations_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_occurrences" ADD CONSTRAINT "issue_occurrences_issueId_issues_id_fkey" FOREIGN KEY ("issueId") REFERENCES "issues"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_occurrences" ADD CONSTRAINT "issue_occurrences_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "issue_occurrences" ADD CONSTRAINT "issue_occurrences_stepId_run_steps_id_fkey" FOREIGN KEY ("stepId") REFERENCES "run_steps"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "issue_verifications" ADD CONSTRAINT "issue_verifications_issueId_issues_id_fkey" FOREIGN KEY ("issueId") REFERENCES "issues"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_verifications" ADD CONSTRAINT "issue_verifications_occurrenceId_issue_occurrences_id_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "issue_occurrences"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "issue_verifications" ADD CONSTRAINT "issue_verifications_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_F6hxXQItJpzW_fkey" FOREIGN KEY ("integrationId") REFERENCES "notification_integrations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_eventId_notification_events_id_fkey" FOREIGN KEY ("eventId") REFERENCES "notification_events"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_integrations" ADD CONSTRAINT "notification_integrations_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plugin_settings" ADD CONSTRAINT "plugin_settings_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "realtime_outbox" ADD CONSTRAINT "realtime_outbox_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "realtime_outbox" ADD CONSTRAINT "realtime_outbox_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "recording_versions" ADD CONSTRAINT "recording_versions_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_stepId_run_steps_id_fkey" FOREIGN KEY ("stepId") REFERENCES "run_steps"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "run_browser_logs" ADD CONSTRAINT "run_browser_logs_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_detail_versions" ADD CONSTRAINT "run_detail_versions_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_runId_test_runs_id_fkey" FOREIGN KEY ("runId") REFERENCES "test_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_modelCallId_model_calls_id_fkey" FOREIGN KEY ("modelCallId") REFERENCES "model_calls"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "submission_requests" ADD CONSTRAINT "submission_requests_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "suite_runs" ADD CONSTRAINT "suite_runs_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "suite_runs" ADD CONSTRAINT "suite_runs_suiteId_test_suites_id_fkey" FOREIGN KEY ("suiteId") REFERENCES "test_suites"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_folderId_test_suites_id_fkey" FOREIGN KEY ("folderId") REFERENCES "test_suites"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_testId_test_cases_id_fkey" FOREIGN KEY ("testId") REFERENCES "test_cases"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_recordingVersionId_recording_versions_id_fkey" FOREIGN KEY ("recordingVersionId") REFERENCES "recording_versions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_sourceRunId_test_runs_id_fkey" FOREIGN KEY ("sourceRunId") REFERENCES "test_runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "test_suites" ADD CONSTRAINT "test_suites_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "test_suites" ADD CONSTRAINT "test_suites_parentId_test_suites_id_fkey" FOREIGN KEY ("parentId") REFERENCES "test_suites"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspaceId_workspaces_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_userId_auth_users_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_ownerUserId_auth_users_id_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "auth_users"("id") ON DELETE CASCADE;