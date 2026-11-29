/** Daily command usage, latency and quick undo (ADR-322 §6). */
export const SELECTION_METRICS_SCHEMA = `
create or replace view selection_command_daily as
with targets as (
  select (occurred_at at time zone 'UTC')::date as day, org_id,
         props->>'objectType' as object_type, props->>'scope' as scope, count(*) as selections
  from metrics_events
  where name = 'command.selection'
  group by 1, 2, 3, 4
), commands as (
  select (
           (occurred_at - coalesce((props->>'undoMs')::integer, 0) * interval '1 millisecond')
           at time zone 'UTC'
         )::date as day,
         org_id, props->>'objectType' as object_type, props->>'scope' as scope,
         props->>'commandId' as command_id, props->>'surface' as surface,
         count(*) filter (where name = 'command.run') as runs,
         count(*) filter (where name = 'command.undo') as quick_undos,
         count(props->>'selectionMs') as timed_runs,
         percentile_cont(0.5) within group (order by (props->>'selectionMs')::integer) as median_selection_ms,
         percentile_cont(0.9) within group (order by (props->>'selectionMs')::integer) as p90_selection_ms
  from metrics_events
  where name in ('command.run', 'command.undo')
  group by 1, 2, 3, 4, 5, 6
)
select c.*, coalesce(t.selections, 0) as selections,
       c.runs::numeric / nullif(t.selections, 0) as runs_per_selection,
       c.quick_undos::numeric / nullif(c.runs, 0) as quick_undo_rate
from commands c
left join targets t using (day, org_id, object_type, scope);
`;
