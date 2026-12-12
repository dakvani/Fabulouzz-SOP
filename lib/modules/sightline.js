'use strict';
/* Project command center ("SightLine" inside SOP): everything a project dashboard shows,
   worked out from the project, its tasks, milestones, site updates and work orders.

   One function feeds four screens, each seeing only what it may:
     staff      Projects → Dashboards (and the printed project report)
     finance    + contract value, budget, costs and invoicing (accounts permission)
     client     the wall display link and the customer portal: no money, no internal notes,
                only site updates marked "show to the client" */

const WIDGETS = {
  ticker: 'Live status ticker', progress: 'Overall progress ring', health: 'Project health & schedule variance',
  burndown: 'Remaining work burn-down', scurve: 'S-curve: planned vs actual', status_mix: 'Task status distribution',
  safety: 'Site safety gauge', weather: 'Live site weather', milestones: 'Milestone countdown', ongoing: 'Ongoing works',
  info: 'Project info & contacts', feed: 'Live activity feed', gantt: 'Gantt timeline', kanban: 'Kanban board',
  tasks: 'Task checklist', workorders: 'Site visits (work orders)', finance: 'Budget & billing (staff only)',
};
const TEMPLATES = {
  construction: ['ticker', 'progress', 'health', 'burndown', 'scurve', 'safety', 'weather', 'milestones', 'ongoing', 'info', 'feed', 'gantt'],
  software: ['ticker', 'progress', 'health', 'status_mix', 'milestones', 'info', 'kanban', 'tasks', 'feed'],
  operations: ['ticker', 'progress', 'health', 'status_mix', 'ongoing', 'workorders', 'info', 'tasks', 'feed'],
  events: ['ticker', 'progress', 'milestones', 'weather', 'info', 'kanban', 'feed'],
  custom: ['ticker', 'progress', 'health', 'milestones', 'info', 'gantt'],
};

const num = (v) => Number(v) || 0;
const day = (s) => String(s || '').slice(0, 10);
const ms = (d) => Date.parse(day(d) + 'T00:00:00Z');
const todayStr = () => new Date().toISOString().slice(0, 10);
const addDay = (d, n) => new Date(ms(d) + n * 864e5).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((ms(b) - ms(a)) / 864e5);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const DONE = { done: 1, review: 0.8, in_progress: 0.4, todo: 0, blocked: 0 };

function widgetsFor(p) {
  let w = null;
  try { w = p.display_widgets ? JSON.parse(p.display_widgets) : null; } catch (e) { w = null; }
  const list = Array.isArray(w) && w.length ? w : TEMPLATES[p.project_type] || TEMPLATES.construction;
  return list.filter(x => WIDGETS[x]);
}

/* a task's planned share of completion on a given day: 0 before it starts, 1 once it is due */
function plannedShare(t, d) {
  const s = t._start, e = t._due;
  if (!s || !e) return 0;
  if (d < s) return 0;
  if (d >= e) return 1;
  return clamp((diffDays(s, d) + 1) / (diffDays(s, e) + 1), 0, 1);
}

async function projectData(db, id, opts = {}) {
  if (!id) return null;
  const p = await db.get('projects', id);
  if (!p) return null;
  const t = todayStr();
  const customer = p.customer_id ? await db.get('customers', p.customer_id) : null;
  const tasksRaw = await db.list('project_tasks', { project_id: id });
  const tasks = tasksRaw.slice().sort((a, b) => (num(a.task_no) || 1e9) - (num(b.task_no) || 1e9)
    || String(a.start_date || a.due_date || '9').localeCompare(String(b.start_date || b.due_date || '9'))
    || String(a.created_at).localeCompare(String(b.created_at)));
  // dates every task can be drawn with: its own, else the project's
  let start = day(p.start_date), end = day(p.end_date);
  for (const x of tasks) {
    // a task with only a due date is planned to run from the project start up to that date
    x._start = day(x.start_date || p.start_date || x.due_date);
    x._due = day(x.due_date || x.start_date || p.end_date || p.start_date);
    if (x._start && x._due && x._due < x._start) x._due = x._start;
    if (x._start && (!start || x._start < start)) start = x._start;
    if (x._due && (!end || x._due > end)) end = x._due;
  }
  if (!start) start = day(p.created_at) || t;
  if (!end || end < start) end = start;

  const weight = (x) => num(x.est_hours) || 1;
  const W = tasks.reduce((s, x) => s + weight(x), 0) || 1;
  const progress = tasks.length ? Math.round(tasks.reduce((s, x) => s + weight(x) * (DONE[x.status] || 0), 0) / W * 100) : num(p.progress);
  const planned = tasks.length ? Math.round(tasks.reduce((s, x) => s + weight(x) * plannedShare(x, t), 0) / W * 100)
    : clamp(Math.round(diffDays(start, t) / Math.max(1, diffDays(start, end)) * 100), 0, 100);
  const counts = { todo: 0, in_progress: 0, review: 0, done: 0, blocked: 0, total: tasks.length };
  for (const x of tasks) counts[x.status] = (counts[x.status] || 0) + 1;
  const overdue = tasks.filter(x => x.status !== 'done' && x._due && x._due < t);

  const totalDays = diffDays(start, end) + 1;
  const elapsed = clamp(diffDays(start, t) + 1, 0, totalDays);
  const daysLeft = p.status === 'completed' ? 0 : end ? diffDays(t, end) : null;

  // health: 100 less the schedule gap, late tasks and blocked tasks
  const gap = Math.max(0, planned - progress);
  let health = Math.round(clamp(100 - gap * 1.3 - overdue.length * 4 - counts.blocked * 6, 0, 100));
  if (p.status === 'completed') health = 100;
  const healthLabel = p.status === 'completed' ? 'Completed' : p.status === 'on_hold' ? 'On hold' : health >= 75 ? 'On track' : health >= 50 ? 'At risk' : 'Critical';

  /* S-curve and burn-down: one point per day (per week on long projects). The actual line comes
     from when tasks were last changed: a done task counts as done from that day. */
  const step = totalDays > 120 ? 7 : totalDays > 45 ? 2 : 1;
  const series = [];
  for (let i = 0; ; i += step) {
    const d = addDay(start, i);
    if (d > end) { if (series.length && series[series.length - 1].d !== end) series.push(point(end)); break; }
    series.push(point(d));
  }
  function point(d) {
    const pl = tasks.length ? tasks.reduce((s, x) => s + weight(x) * plannedShare(x, d), 0) / W * 100
      : clamp(diffDays(start, d) / Math.max(1, totalDays - 1) * 100, 0, 100);
    let ac = null;
    if (d <= t) {
      ac = tasks.length ? tasks.reduce((s, x) => {
        const changed = day(x.updated_at || x.created_at);
        if (x.status === 'done') return s + (changed <= d ? weight(x) : 0);
        if (DONE[x.status] && x._start && x._start <= d) return s + weight(x) * DONE[x.status] * (changed <= d ? 1 : 0.5);
        return s;
      }, 0) / W * 100 : (d === t ? progress : null);
    }
    return { d, planned: Math.round(pl), actual: ac === null ? null : Math.round(ac) };
  }

  const milestones = (await db.list('project_milestones', { project_id: id }, '"due_date"')).map(m => ({
    id: m.id, name: m.name, due_date: m.due_date, status: m.status, days_to: m.due_date ? diffDays(t, m.due_date) : null,
    ...(opts.finance ? { amount: num(m.amount), invoice_number: m.invoice_number } : {}),
  }));
  let updates = await db.list('project_updates', { project_id: id }, '"created_at" DESC');
  if (!opts.staff) updates = updates.filter(u => u.visible_to_client === '1' || u.visible_to_client === true);
  updates = updates.slice(0, 40).map(u => ({ id: u.id, title: u.title, body: u.body, kind: u.kind, pinned: u.pinned === '1' || u.pinned === true,
    photo: !!u.photo, by: u.by_user || u.created_by, created_at: u.created_at, ...(opts.staff ? { visible_to_client: u.visible_to_client === '1' || u.visible_to_client === true } : {}) }));
  const wos = await db.list('work_orders', { project_id: id }, '"created_at" DESC');
  const workorders = wos.slice(0, 12).map(w => ({ id: w.id, number: w.number, status: w.status, work_type: w.work_type,
    date: w.visit_date || w.scheduled_date, team: w.technicians }));

  const out = {
    today: t,
    project: {
      id: p.id, number: p.number, name: p.name, status: p.status, priority: p.priority, location: p.location, manager: p.manager,
      project_engineer: p.project_engineer, reporting_to: p.reporting_to, client_contact: p.client_contact, client_phone: p.client_phone,
      start_date: p.start_date || start, end_date: p.end_date || end, description: p.description, po_ref: opts.staff ? p.po_ref : undefined,
      safety_score: p.safety_score === null || p.safety_score === undefined || p.safety_score === '' ? null : num(p.safety_score),
      latitude: p.latitude === null || p.latitude === '' || p.latitude === undefined ? null : num(p.latitude),
      longitude: p.longitude === null || p.longitude === '' || p.longitude === undefined ? null : num(p.longitude),
      project_type: p.project_type || 'construction', theme: p.display_theme || 'emerald',
      ...(opts.staff ? { display_enabled: p.display_enabled === '1' || p.display_enabled === true, display_token: p.display_token || '' } : {}),
    },
    customer: customer ? customer.name : '',
    widgets: widgetsFor(p).filter(w => w !== 'finance' || opts.finance),
    metrics: {
      progress, planned, variance: progress - planned, health, health_label: healthLabel, counts, overdue: overdue.length,
      total_days: totalDays, elapsed_days: elapsed, days_left: daysLeft, start, end,
    },
    tasks: tasks.map(x => ({ id: x.id, task_no: x.task_no, title: x.title, description: x.description, status: x.status, priority: x.priority,
      assignee: x.assignee, start_date: x._start, due_date: x._due, depends_on: x.depends_on, overdue: x.status !== 'done' && x._due < t })),
    series, milestones, updates, workorders,
    wo_counts: { open: wos.filter(w => ['scheduled', 'in_progress', 'on_hold', 'completed', 'signed'].includes(w.status)).length, done: wos.filter(w => ['closed', 'invoiced'].includes(w.status)).length },
  };
  if (opts.finance) {
    const costs = (await db.list('expenses', { project_id: id })).filter(e => ['approved', 'paid'].includes(e.status)).reduce((s, e) => s + num(e.total), 0)
      + (await db.list('supplier_bills', { project_id: id })).filter(b => b.status !== 'cancelled').reduce((s, b) => s + num(b.total), 0);
    out.finance = { contract_value: num(p.contract_value), budget: num(p.budget), costs: Math.round(costs * 100) / 100,
      invoiced: milestones.filter(m => m.status === 'invoiced').reduce((s, m) => s + num(m.amount), 0) };
  }
  return out;
}

async function projectList(db) {
  const cust = {};
  for (const c of await db.list('customers')) cust[c.id] = c.name;
  const out = [];
  for (const p of await db.list('projects', {}, '"created_at" DESC')) {
    if (['cancelled'].includes(p.status)) continue;
    const d = await projectData(db, p.id, { staff: true });
    out.push({ id: p.id, number: p.number, name: p.name, status: p.status, customer: cust[p.customer_id] || '', location: p.location,
      end_date: d.project.end_date, theme: d.project.theme, display_enabled: d.project.display_enabled, ...d.metrics });
  }
  return out;
}

module.exports = { projectData, projectList, WIDGETS, TEMPLATES };
