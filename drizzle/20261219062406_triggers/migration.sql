CREATE FUNCTION testdog_run_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."realtimeRevision" := 1;
  ELSIF (to_jsonb(NEW) - ARRAY['leaseUntil', 'realtimeRevision'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['leaseUntil', 'realtimeRevision']) THEN
    NEW."realtimeRevision" := OLD."realtimeRevision" + 1;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_run_revision BEFORE INSERT OR UPDATE ON test_runs
FOR EACH ROW EXECUTE FUNCTION testdog_run_revision();
--> statement-breakpoint
CREATE FUNCTION testdog_realtime_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_data jsonb;
  run_id uuid;
  ws_id uuid;
  rev integer;
  event_kind text;
  summary_changed boolean := false;
BEGIN
  row_data := to_jsonb(NEW);
  IF TG_TABLE_NAME = 'test_runs' THEN
    IF TG_OP = 'UPDATE' AND
      (row_data - ARRAY['leaseUntil', 'realtimeRevision']) IS NOT DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['leaseUntil', 'realtimeRevision']) THEN
      RETURN NEW;
    END IF;
    run_id := NEW.id;
    ws_id := NEW."workspaceId";
    rev := NEW."realtimeRevision";
    event_kind := 'run';
    IF TG_OP = 'INSERT' THEN
      summary_changed := true;
    ELSE
      summary_changed := (row_data - ARRAY['leaseUntil', 'realtimeRevision', 'plan', 'environmentSnapshot', 'capabilities', 'evidenceComplete'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['leaseUntil', 'realtimeRevision', 'plan', 'environmentSnapshot', 'capabilities', 'evidenceComplete']);
    END IF;
  ELSIF TG_TABLE_NAME = 'test_cases' THEN
    ws_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."workspaceId" ELSE NEW."workspaceId" END;
    INSERT INTO realtime_outbox("workspaceId", kind, data, summary) VALUES (ws_id, 'tests', '{}', true);
    RETURN NULL;
  ELSE
    run_id := NEW."runId";
    SELECT "workspaceId" INTO ws_id FROM test_runs WHERE id = run_id;
    UPDATE test_runs SET "realtimeRevision" = "realtimeRevision" + 1
      WHERE id = run_id RETURNING "realtimeRevision" INTO rev;
    event_kind := CASE TG_TABLE_NAME WHEN 'run_steps' THEN 'step'
      WHEN 'run_artifacts' THEN 'artifact'
      WHEN 'automation_run_events' THEN 'event' ELSE 'log' END;
    row_data := row_data - 'path';
  END IF;
  INSERT INTO realtime_outbox("workspaceId", "runId", revision, kind, data, summary)
    VALUES (ws_id, run_id, rev, event_kind, row_data, summary_changed);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_run_event AFTER INSERT OR UPDATE ON test_runs
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE TRIGGER testdog_step_event AFTER INSERT OR UPDATE ON run_steps
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE TRIGGER testdog_artifact_event AFTER INSERT ON run_artifacts
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE TRIGGER testdog_log_event AFTER INSERT ON run_browser_logs
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE TRIGGER testdog_execution_event AFTER INSERT ON automation_run_events
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE TRIGGER testdog_test_event AFTER INSERT OR UPDATE OR DELETE ON test_cases
FOR EACH ROW EXECUTE FUNCTION testdog_realtime_event();
--> statement-breakpoint
CREATE FUNCTION testdog_notification_emit(ws_id uuid, event_kind text, source_key text, message_title text, message_body text, message_path text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE event_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM notification_integrations i WHERE i."workspaceId" = ws_id AND i.enabled AND i.events ? event_kind) THEN RETURN; END IF;
  INSERT INTO notification_events ("workspaceId", "sourceKey", "eventType", payload)
    VALUES (ws_id, source_key, event_kind, jsonb_build_object('title', message_title, 'body', message_body, 'path', message_path))
    ON CONFLICT ("sourceKey") DO NOTHING RETURNING id INTO event_id;
  IF event_id IS NULL THEN SELECT id INTO event_id FROM notification_events WHERE "sourceKey" = source_key; END IF;
  INSERT INTO notification_deliveries ("integrationId", "integrationVersion", "eventId")
    SELECT i.id, i.version, event_id FROM notification_integrations i
    WHERE i."workspaceId" = ws_id AND i.enabled AND i.events ? event_kind
    ON CONFLICT ("integrationId", "eventId") DO NOTHING;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION testdog_notify_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE verification record; status_label text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status NOT IN ('passed','failed','cancelled') THEN RETURN NEW; END IF;
  IF NEW.status = 'failed' THEN
    PERFORM testdog_notification_emit(NEW."workspaceId", 'run.failed', 'run.failed:' || NEW.id, '执行失败：' || NEW.name, '测试执行失败，请打开执行记录查看失败步骤和证据。', '/runs/' || NEW.id);
  END IF;
  status_label := CASE NEW.status WHEN 'passed' THEN '通过' WHEN 'failed' THEN '失败' ELSE '已停止' END;
  FOR verification IN SELECT v.id, v."issueId" FROM issue_verifications v JOIN issues i ON i.id = v."issueId" WHERE v."runId" = NEW.id AND i."workspaceId" = NEW."workspaceId" LOOP
    PERFORM testdog_notification_emit(NEW."workspaceId", 'verification.completed', 'verification.completed:' || verification.id, '回归执行完成：' || NEW.name, '执行结果：' || status_label || '。请打开问题详情确认目标验证结论。', '/issues/' || verification."issueId");
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_notify_run AFTER UPDATE OF status ON test_runs
FOR EACH ROW EXECUTE FUNCTION testdog_notify_run();
--> statement-breakpoint
CREATE FUNCTION testdog_notify_issue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE status_label text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM testdog_notification_emit(NEW."workspaceId", 'issue.created', 'issue.created:' || NEW.id, '新问题：' || NEW.title, '测试工作区中创建了新问题，请查看发现记录和相关证据。', '/issues/' || NEW.id);
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    status_label := CASE NEW.status WHEN 'open' THEN '待确认' WHEN 'in_progress' THEN '处理中' WHEN 'pending_verification' THEN '待验证' ELSE '已关闭' END;
    PERFORM testdog_notification_emit(NEW."workspaceId", 'issue.status_changed', 'issue.status_changed:' || NEW.id || ':' || NEW.version, '问题状态更新：' || NEW.title, '当前状态：' || status_label, '/issues/' || NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_notify_issue AFTER INSERT OR UPDATE OF status ON issues
FOR EACH ROW EXECUTE FUNCTION testdog_notify_issue();
--> statement-breakpoint
CREATE FUNCTION testdog_suite_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws_id uuid;
BEGIN
  ws_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."workspaceId" ELSE NEW."workspaceId" END;
  INSERT INTO realtime_outbox("workspaceId", kind, data, summary)
    VALUES (ws_id, 'suites', '{}', true);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_suite_event AFTER INSERT OR UPDATE OR DELETE ON test_suites
FOR EACH ROW EXECUTE FUNCTION testdog_suite_event();
--> statement-breakpoint
CREATE FUNCTION testdog_model_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws_id uuid; rev integer;
BEGIN
  UPDATE test_runs SET "realtimeRevision" = "realtimeRevision" + 1 WHERE id = NEW."runId"
    RETURNING "workspaceId", "realtimeRevision" INTO ws_id, rev;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO realtime_outbox("workspaceId", "runId", revision, kind, data)
    VALUES (ws_id, NEW."runId", rev, 'model', '{}');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_model_event AFTER INSERT ON model_calls
FOR EACH ROW EXECUTE FUNCTION testdog_model_event();
--> statement-breakpoint
CREATE FUNCTION testdog_issue_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE issue_id uuid; ws_id uuid; related_run uuid; row_data jsonb;
BEGIN
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  issue_id := CASE WHEN TG_TABLE_NAME = 'issues' THEN (row_data->>'id')::uuid ELSE (row_data->>'issueId')::uuid END;
  IF TG_TABLE_NAME = 'issues' THEN
    ws_id := (row_data->>'workspaceId')::uuid;
  ELSE
    SELECT "workspaceId" INTO ws_id FROM issues WHERE id = issue_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO realtime_outbox("workspaceId", kind, data, summary)
    VALUES (ws_id, 'issues', '{}', true);
  FOR related_run IN
    SELECT "runId" FROM issue_occurrences WHERE "issueId" = issue_id
    UNION SELECT "runId" FROM issue_verifications WHERE "issueId" = issue_id
    UNION SELECT (row_data->>'runId')::uuid WHERE row_data->>'runId' IS NOT NULL
    ORDER BY 1
  LOOP
    INSERT INTO realtime_outbox("workspaceId", "runId", kind, data)
      VALUES (ws_id, related_run, 'issues', '{}');
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_issue_event AFTER INSERT OR UPDATE OR DELETE ON issues
FOR EACH ROW EXECUTE FUNCTION testdog_issue_event();
--> statement-breakpoint
CREATE TRIGGER testdog_occurrence_event AFTER INSERT OR UPDATE OR DELETE ON issue_occurrences
FOR EACH ROW EXECUTE FUNCTION testdog_issue_event();
--> statement-breakpoint
CREATE TRIGGER testdog_verification_event AFTER INSERT OR UPDATE OR DELETE ON issue_verifications
FOR EACH ROW EXECUTE FUNCTION testdog_issue_event();
--> statement-breakpoint
CREATE FUNCTION testdog_detail_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'test_runs' THEN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO run_detail_versions ("runId") VALUES (NEW.id);
    ELSIF (to_jsonb(NEW) - 'leaseUntil') IS DISTINCT FROM (to_jsonb(OLD) - 'leaseUntil') THEN
      UPDATE run_detail_versions SET version = gen_random_uuid() WHERE "runId" = NEW.id;
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      UPDATE run_detail_versions SET version = gen_random_uuid() WHERE "runId" = OLD."runId";
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE run_detail_versions SET version = gen_random_uuid() WHERE "runId" = NEW."runId";
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_detail_version AFTER INSERT OR UPDATE ON test_runs
FOR EACH ROW EXECUTE FUNCTION testdog_detail_version();
--> statement-breakpoint
CREATE TRIGGER testdog_step_detail_version AFTER INSERT OR UPDATE OR DELETE ON run_steps
FOR EACH ROW EXECUTE FUNCTION testdog_detail_version();
--> statement-breakpoint
CREATE TRIGGER testdog_artifact_detail_version AFTER INSERT OR UPDATE OR DELETE ON run_artifacts
FOR EACH ROW EXECUTE FUNCTION testdog_detail_version();
--> statement-breakpoint
CREATE TRIGGER testdog_event_detail_version AFTER INSERT OR UPDATE OR DELETE ON automation_run_events
FOR EACH ROW EXECUTE FUNCTION testdog_detail_version();
--> statement-breakpoint
CREATE FUNCTION testdog_delivery_ready() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws_id uuid;
BEGIN
  IF NEW.status = 'pending' AND (TG_OP = 'INSERT' OR
    (NEW.status, NEW."nextAttemptAt") IS DISTINCT FROM (OLD.status, OLD."nextAttemptAt")) THEN
    SELECT "workspaceId" INTO ws_id FROM notification_integrations WHERE id = NEW."integrationId";
    IF ws_id IS NOT NULL THEN
      INSERT INTO realtime_outbox("workspaceId", kind, data) VALUES (ws_id, 'notification', '{}');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER testdog_delivery_ready AFTER INSERT OR UPDATE ON notification_deliveries
FOR EACH ROW EXECUTE FUNCTION testdog_delivery_ready();
