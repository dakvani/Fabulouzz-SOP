'use strict';
/* Project status report, laid out like the original SightLine executive report (not the quotation
   letterhead): a branded header band on every sheet, a hero card, headline KPI cards, the work
   distribution bar, the stakeholder directory and an executive summary on the first page; then the
   work breakdown, milestones, site updates, and a landscape Gantt chart. The footer sits on the
   bottom edge of every sheet with "Page x of y".

   Branding is the company's own (Settings → Branding): logo, legal name, VAT / CR, colours and the
   contact line, so a project prints under the company it belongs to.

   The page lays itself out in the browser: blocks flow into A4 sheets, long tables split across
   sheets with their header row repeated. */
const { esc, fmtDate, logoSrc } = require('../docs');

const HEX = /^#[0-9a-f]{6}$/i;
const ST = { todo: ['Planned', '#94A3B8'], in_progress: ['In progress', '#0EA5E9'], review: ['Review', '#F59E0B'], done: ['Completed', '#10B981'], blocked: ['Blocked', '#EF4444'] };
const KIND = { update: 'Update', site_log: 'Site log', milestone: 'Milestone', broadcast: 'Announcement', alert: 'Alert', safety: 'Safety' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? m[3] + ' ' + MON[Number(m[2]) - 1] + ' ' + m[1] : ''; };
const ms = (d) => Date.parse(String(d).slice(0, 10) + 'T00:00:00Z');
const text = (v) => esc(v).replace(/\n/g, '<br>');

function projectReport(d, S) {
  const p = d.project, m = d.metrics, c = m.counts;
  const accent = HEX.test(S.doc_accent_color || '') ? S.doc_accent_color : '#27BB36';
  const title = HEX.test(S.doc_title_color || '') ? S.doc_title_color : '#1E8F2A';
  const ink = HEX.test(S.doc_ink_color || '') ? S.doc_ink_color : '#0F172A';
  const company = S.company_en || '';
  const logo = logoSrc(S);
  const reg = [S.vat_no ? 'VAT ' + esc(S.vat_no) : '', S.cr_no ? 'CR ' + esc(S.cr_no) : ''].filter(Boolean).join(' &nbsp;·&nbsp; ');
  const contact = [S.phone1, S.email, S.website].filter(Boolean).map(esc).join(' &nbsp;·&nbsp; ');
  const tone = m.health >= 75 ? 'good' : m.health >= 50 ? 'warn' : 'bad';
  const stateLabel = { active: 'Active execution', on_hold: 'On hold', completed: 'Completed', planning: 'Planning', draft: 'Planning' }[p.status] || String(p.status || '').replace(/_/g, ' ');

  /* ---------- page 1: executive brief ---------- */
  const kpi = (t, v, sub, col, pct) => `<div class="kpi" style="--k:${col}"><span>${t}</span><b>${v}</b><small>${sub}</small>${pct === undefined ? '' : `<i><em style="width:${Math.max(0, Math.min(100, pct)).toFixed(0)}%"></em></i>`}</div>`;
  const toneCol = { good: '#10B981', warn: '#F59E0B', bad: '#EF4444' };
  const segs = ['done', 'in_progress', 'review', 'todo', 'blocked'].filter(k => c[k]);
  const dir = (k, v) => `<div class="dr"><span>${k}</span><b>${esc(v || '—')}</b></div>`;
  const variance = (m.variance > 0 ? '+' : '') + m.variance;
  const summary = `As of ${longDate(d.today)}, <b>${esc(p.name)}</b> stands at <b>${m.progress}%</b> complete against <b>${m.planned}%</b> planned
    (${variance} points${m.variance < 0 ? ' behind' : m.variance > 0 ? ' ahead of' : ' on'} plan). ${c.done} of ${c.total} work package${c.total === 1 ? '' : 's'} ${c.done === 1 ? 'is' : 'are'} complete,
    ${c.in_progress + c.review} in progress and ${c.todo} planned${c.blocked ? ', with ' + c.blocked + ' blocked' : ''}.
    ${m.overdue ? `<b>${m.overdue}</b> task${m.overdue === 1 ? ' is' : 's are'} past its due date. ` : 'No task is past its due date. '}
    ${m.days_left === null ? '' : m.days_left >= 0 ? `${m.days_left} calendar day${m.days_left === 1 ? '' : 's'} remain to the target finish on ${longDate(m.end)}.` : `The target finish of ${longDate(m.end)} has passed by ${Math.abs(m.days_left)} day${m.days_left === -1 ? '' : 's'}.`}
    Overall project health is rated <b>${esc(m.health_label)}</b> (${m.health}/100).`;

  const blocks = [];
  blocks.push(`<div class="hero"><div class="pills"><span class="pill solid">${esc(p.number || 'Project')}</span><span class="pill">${esc(stateLabel)}</span>
      <span class="pill ${tone}">${esc(m.health_label)}</span></div>
    <h1>${esc(p.name)}</h1>
    <div class="sub">${[p.location ? 'Site: ' + esc(p.location) : '', d.customer ? 'Client: ' + esc(d.customer) : '', 'Contractor: ' + esc(company), 'Duration: ' + esc(longDate(p.start_date)) + ' → ' + esc(longDate(p.end_date))].filter(Boolean).join(' &nbsp;•&nbsp; ')}</div></div>`);
  blocks.push(`<div class="kpis">
    ${kpi('Overall progress', m.progress + '%', 'Planned ' + m.planned + '% · ' + variance + ' pts', accent, m.progress)}
    ${kpi('Deliverables', c.done + ' / ' + c.total, (c.in_progress + c.review) + ' in progress', '#10B981', c.total ? c.done / c.total * 100 : 0)}
    ${kpi('Schedule', m.total_days + ' days', m.days_left === null ? '' : m.days_left >= 0 ? m.days_left + ' days remaining' : Math.abs(m.days_left) + ' days past finish', '#0EA5E9', m.total_days ? m.elapsed_days / m.total_days * 100 : 0)}
    ${kpi('Project health', esc(m.health_label), m.health + '/100 · ' + m.overdue + ' past due', toneCol[tone], m.health)}</div>`);
  blocks.push(`<div class="sh"><b>Deliverable work distribution</b><small>${c.total} work package${c.total === 1 ? '' : 's'}</small></div>
    <div class="dist">${c.total ? segs.map(k => `<i style="flex:${c[k]};background:${ST[k][1]}">${c[k] / c.total > .07 ? c[k] : ''}</i>`).join('') : '<i style="flex:1;background:#E2E8F0"></i>'}</div>
    <div class="leg">${['done', 'in_progress', 'review', 'todo', 'blocked'].map(k => `<span><i style="background:${ST[k][1]}"></i>${ST[k][0]}: ${c[k] || 0} (${c.total ? Math.round((c[k] || 0) / c.total * 100) : 0}%)</span>`).join('')}</div>`);
  blocks.push(`<div class="sh"><b>Project governance &amp; stakeholder directory</b><small>Authorised contacts</small></div>
    <div class="dir"><div><h4>Client &amp; project owner</h4>${dir('Client', d.customer)}${dir('Authorised contact', p.client_contact)}${dir('Phone', p.client_phone)}
      ${dir('Reporting to', p.reporting_to)}${dir('Project reference', p.number)}</div>
    <div><h4>Executing contractor &amp; engineering</h4>${dir('Contractor', company)}${dir('Project manager', p.manager)}${dir('Project engineer', p.project_engineer)}
      ${dir('Contractor phone', S.phone1)}${dir('Site / location', p.location)}</div></div>`);
  blocks.push(`<div class="note"><h4>Executive summary</h4><p>${summary}</p>
    <small>Report ref ${esc((p.number || 'PRJ') + '-' + String(d.today).replace(/-/g, ''))} &nbsp;•&nbsp; Prepared from the live project record on ${esc(longDate(d.today))}</small></div>`);
  if (p.description) blocks.push(`<div class="note plain"><h4>Scope of work</h4><p>${text(p.description)}</p></div>`);

  /* ---------- work breakdown, milestones ---------- */
  blocks.push(`<div class="sh brk"><b>Deliverable work breakdown structure</b><small>${d.tasks.length} item${d.tasks.length === 1 ? '' : 's'}</small></div>`);
  blocks.push(`<table class="tb rt"><thead><tr><th class="n">#</th><th style="width:30%">Scope of work</th><th>Description</th><th class="st">Status</th><th class="dt">Planned start</th><th class="dt">Planned due</th><th class="du">Days</th></tr></thead><tbody>
    ${d.tasks.map((t, i) => `<tr><td class="n">${esc(t.task_no || String(i + 1).padStart(2, '0'))}</td><td><b>${esc(t.title)}</b>${t.assignee ? `<small>${esc(t.assignee)}</small>` : ''}</td>
      <td>${text(t.description || '')}</td><td class="st"><span style="color:${(ST[t.status] || ST.todo)[1]}">${esc((ST[t.status] || [t.status])[0])}</span>${t.overdue ? '<small class="late">past due</small>' : ''}</td>
      <td class="dt">${esc(fmtDate(t.start_date || ''))}</td><td class="dt">${esc(fmtDate(t.due_date || ''))}</td>
      <td class="du">${t.start_date && t.due_date ? Math.round((ms(t.due_date) - ms(t.start_date)) / 864e5) + 1 : ''}</td></tr>`).join('') || '<tr><td colspan="7">No tasks yet.</td></tr>'}</tbody></table>`);
  if (d.milestones.length) {
    blocks.push(`<div class="sh"><b>Milestones &amp; phase gates</b><small>${d.milestones.length}</small></div>`);
    blocks.push(`<table class="tb rt"><thead><tr><th>Milestone</th><th class="dt">Due</th><th class="dt">Countdown</th><th class="st">Status</th></tr></thead><tbody>
      ${d.milestones.map(x => { const done = ['done', 'invoiced', 'achieved', 'paid'].includes(x.status);
        return `<tr><td><b>${esc(x.name)}</b></td><td class="dt">${esc(fmtDate(x.due_date || ''))}</td>
        <td class="dt">${done ? 'Achieved' : x.days_to === null ? '' : x.days_to < 0 ? `<span class="late">${Math.abs(x.days_to)} d late</span>` : x.days_to + ' d'}</td>
        <td class="st">${esc(String(x.status || '').replace(/_/g, ' '))}</td></tr>`; }).join('')}</tbody></table>`);
  }

  /* ---------- site updates ---------- */
  const ups = d.updates.slice(0, 12);
  blocks.push(`<div class="sh brk"><b>Field updates &amp; site log</b><small>${ups.length ? 'Latest ' + ups.length : 'None recorded'}</small></div>`);
  if (!ups.length) blocks.push(`<div class="note"><h4>All field operations proceeding normally</h4><p>No safety advisories, stoppages or site updates have been recorded for this project.</p></div>`);
  for (const u of ups) {
    const col = u.kind === 'alert' || u.kind === 'safety' ? '#EF4444' : u.kind === 'milestone' ? accent : '#0EA5E9';
    const at = u.created_at ? new Date(u.created_at) : null;
    blocks.push(`<div class="upd" style="--u:${col}"><div class="uh"><span class="pill solid" style="background:${col}">${esc(KIND[u.kind] || 'Update')}</span>
      <b>${esc(u.title)}</b><small>${at ? esc(at.toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })) : ''}${u.by ? ' · ' + esc(u.by) : ''}</small></div>
      ${u.body ? `<p>${text(u.body)}</p>` : ''}${u.photo ? `<img src="/files/img/project_updates/${esc(u.id)}/photo" alt="">` : ''}</div>`);
  }

  /* ---------- Gantt (landscape) ---------- */
  if (d.tasks.length) {
    const s = ms(m.start), e = ms(m.end) + 864e5, span = Math.max(864e5, e - s);
    const pos = (x) => Math.max(0, Math.min(100, (ms(x) - s) / span * 100));
    const months = [];
    const m0 = new Date(s); m0.setUTCDate(1);
    for (let x = new Date(m0); x.getTime() < e; x.setUTCMonth(x.getUTCMonth() + 1)) {
      const a = Math.max(s, x.getTime()), nx = new Date(x); nx.setUTCMonth(nx.getUTCMonth() + 1);
      months.push({ l: MON[x.getUTCMonth()] + ' ' + x.getUTCFullYear(), a: (a - s) / span * 100, w: (Math.min(e, nx.getTime()) - a) / span * 100 });
    }
    // week ticks (or every day on short projects)
    const days = Math.round(span / 864e5), stepD = days <= 45 ? 1 : 7;
    const ticks = [];
    for (let t = s; t < e; t += stepD * 864e5) ticks.push({ p: (t - s) / span * 100, l: new Date(t).getUTCDate(), wk: [5, 6].includes(new Date(t).getUTCDay()) });
    const today = d.today >= m.start && d.today <= m.end ? pos(d.today) : null;
    const grid = `background-image:${months.map(x => `linear-gradient(90deg,transparent calc(${x.a}% - .5px),#CBD5E1 calc(${x.a}% - .5px),#CBD5E1 calc(${x.a}% + .5px),transparent calc(${x.a}% + .5px))`).join(',')}`;
    blocks.push(`<div class="sh brk land"><b>Master timeline · Gantt chart</b><small>${esc(longDate(m.start))} → ${esc(longDate(m.end))} · ${m.total_days} days</small></div>`);
    blocks.push(`<table class="gantt rt land"><thead><tr><th class="gl">Deliverable scope</th><th class="gd">Days</th><th class="gs">
        <div class="gm">${months.map(x => `<i style="left:${x.a}%;width:${x.w}%">${x.l}</i>`).join('')}</div>
        <div class="gk">${ticks.map(t => `<i style="left:${t.p}%" class="${stepD === 1 && t.wk ? 'wk' : ''}">${t.l}</i>`).join('')}</div>
        ${today === null ? '' : `<b class="gtoday" style="left:${today}%">Today</b>`}</th></tr></thead><tbody>
      ${d.tasks.map((t, i) => {
        const a = pos(t.start_date), b = Math.max(a + .6, Math.min(100, (ms(t.due_date) + 864e5 - s) / span * 100));
        const dur = Math.round((ms(t.due_date) - ms(t.start_date)) / 864e5) + 1;
        return `<tr><td class="gl"><em>${esc(t.task_no || String(i + 1).padStart(2, '0'))}</em>${esc(t.title)}</td><td class="gd">${dur}d</td>
          <td class="gs" style="${grid}">${today === null ? '' : `<span class="gtl" style="left:${today}%"></span>`}<span class="bar${t.overdue ? ' late' : ''}" style="left:${a}%;width:${b - a}%;background:${(ST[t.status] || ST.todo)[1]}">${b - a > 7 ? dur + 'd' : ''}</span></td></tr>`;
      }).join('')}</tbody></table>`);
    blocks.push(`<div class="leg land">${['done', 'in_progress', 'review', 'todo', 'blocked'].map(k => `<span><i style="background:${ST[k][1]}"></i>${ST[k][0]}</span>`).join('')}
      <span><i style="background:${accent};width:2px"></i>Today</span><span><i style="outline:1.5px solid #EF4444;background:#fff"></i>Past due</span></div>`);
  }

  /* ---------- sign-off ---------- */
  blocks.push(`<div class="signs"><div><span>Prepared by</span><b>${esc(p.project_engineer || p.manager || '')}</b><small>For ${esc(company)}</small></div>
    <div><span>Reviewed by</span><b>${esc(p.manager && p.manager !== p.project_engineer ? p.manager : '')}</b><small>Project manager</small></div>
    <div><span>Client acknowledgement</span><b>${esc(p.reporting_to || p.client_contact || '')}</b><small>${esc(d.customer || '')}</small></div></div>`);

  const head = `<header class="rh"><div class="rl${logo ? ' lg' : ''}">${logo ? `<img src="${esc(logo)}" alt="${esc(company)}">` : ''}<div><b>${esc(company)}</b>${reg ? `<small>${reg}</small>` : ''}</div></div>
    <div class="rc"><b>Project status report</b><small>Executive progress &amp; execution summary</small></div>
    <div class="rr"><b>Ref: ${esc(p.number || '')}</b><small>Date: ${esc(longDate(d.today))}</small></div></header>`;
  const foot = `<footer class="rf"><span>${esc(company)} &nbsp;•&nbsp; Confidential</span><span class="fc">${contact}</span><span class="pg"></span></footer>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Project status report ${esc(p.number || '')} · ${esc(p.name)}</title>
<style>
@page{size:A4;margin:0}@page land{size:A4 landscape;margin:0}
:root{--acc:${accent};--ttl:${title};--ink:${ink};--sec:#475569;--mut:#64748B;--bd:#E2E8F0;--card:#F8FAFC}
*{box-sizing:border-box}html{background:#5f6368}body{margin:0;font-family:'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:var(--ink);font-size:8.6pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body:not(.ready) #pages{visibility:hidden}
#pages{padding:8mm 0 1px}
.sheet{position:relative;width:210mm;height:297mm;margin:0 auto 8mm;background:#fff;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,.4)}
.sheet.land{width:297mm;height:210mm;page:land}
.rh{position:absolute;left:0;right:0;top:0;height:19mm;background:var(--card);border-top:1.6mm solid var(--acc);border-bottom:.3mm solid var(--bd);display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;padding:0 12mm;gap:6mm}
.rl{display:flex;align-items:center;gap:3mm;min-width:0}.rl>div{min-width:0}.rl img{max-height:11mm;max-width:40mm;object-fit:contain}
.rl.lg{flex-direction:column;align-items:flex-start;gap:.8mm}.rl.lg img{max-height:7.5mm;max-width:42mm}.rl.lg b{font-size:7.6pt}
.rl b{display:block;font-size:9pt;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.rl small{display:block;font-size:6.4pt;color:var(--mut);white-space:nowrap}
.rc{text-align:center}.rc b{display:block;color:var(--ttl);font-size:10pt;letter-spacing:.08em;text-transform:uppercase}.rc small{font-size:6.4pt;color:var(--mut);letter-spacing:.12em;text-transform:uppercase}
.rr{text-align:right}.rr b{display:block;font-size:8pt}.rr small{font-size:6.8pt;color:var(--sec)}
.rf{position:absolute;left:0;right:0;bottom:0;height:9mm;background:var(--card);border-top:.3mm solid var(--bd);display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:0 12mm;gap:4mm;font-size:6.6pt;color:var(--sec)}
.rf .fc{text-align:center;color:var(--mut);white-space:nowrap;overflow:hidden}.rf .pg{text-align:right;font-weight:700;color:var(--ink)}
.body{position:absolute;left:12mm;right:12mm;top:24mm;bottom:13mm;overflow:hidden}
.body>*{margin-bottom:4mm}
.hero{background:var(--card);border:.3mm solid var(--bd);border-left:2.4mm solid var(--acc);border-radius:2.5mm;padding:3.6mm 5mm}
.pills{display:flex;gap:1.5mm;margin-bottom:2mm}.pill{display:inline-block;font-size:6.2pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:.7mm 2.4mm;border-radius:1.2mm;border:.25mm solid var(--acc);color:var(--acc);background:#fff}
.pill.solid{background:var(--acc);color:#fff}.pill.good{color:#059669;border-color:#059669}.pill.warn{color:#B45309;border-color:#B45309}.pill.bad{color:#DC2626;border-color:#DC2626}
.hero h1{margin:0 0 1.4mm;font-size:15pt;line-height:1.2}.hero .sub{color:var(--sec);font-size:7.6pt}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:3.5mm}
.kpi{background:var(--card);border:.3mm solid var(--bd);border-top:1.4mm solid var(--k);border-radius:2mm;padding:2.6mm 3.4mm}
.kpi span{display:block;font-size:6.2pt;font-weight:700;color:var(--sec);letter-spacing:.06em;text-transform:uppercase}.kpi b{display:block;font-size:14pt;color:var(--k);margin:1mm 0 .4mm;white-space:nowrap}
.kpi small{font-size:6.6pt;color:var(--mut)}.kpi i{display:block;height:1.2mm;background:#E2E8F0;border-radius:1mm;margin-top:1.6mm;overflow:hidden}.kpi em{display:block;height:100%;background:var(--k)}
.sh{display:flex;align-items:baseline;gap:2mm;border-bottom:.3mm solid var(--bd);padding-bottom:1.2mm;margin-bottom:2.4mm!important}
.sh::before{content:'';width:1.2mm;height:3.4mm;background:var(--acc);border-radius:.4mm;align-self:center}
.sh b{font-size:8.6pt;text-transform:uppercase;letter-spacing:.06em}.sh small{margin-left:auto;color:var(--mut);font-size:6.8pt}
.dist{display:flex;height:5.5mm;border-radius:1.5mm;overflow:hidden;gap:.4mm;margin-bottom:2mm!important}.dist i{display:flex;align-items:center;justify-content:center;color:#fff;font-style:normal;font-weight:700;font-size:6.6pt}
.leg{display:flex;flex-wrap:wrap;gap:1.5mm 6mm;font-size:7pt;color:var(--sec)}.leg span{display:inline-flex;align-items:center;gap:1.5mm}.leg i{display:inline-block;width:4mm;height:2.8mm;border-radius:.6mm}
.dir{display:grid;grid-template-columns:1fr 1fr;background:var(--card);border:.3mm solid var(--bd);border-radius:2.5mm}
.dir>div{padding:3mm 5mm}.dir>div:first-child{border-right:.3mm solid var(--bd)}
.dir h4,.note h4{margin:0 0 2mm;color:var(--acc);font-size:7.6pt;text-transform:uppercase;letter-spacing:.05em}
.dr{margin-bottom:1.8mm}.dr span{display:block;font-size:6.6pt;color:var(--mut)}.dr b{font-size:8pt}
.note{background:var(--card);border:.3mm solid var(--bd);border-radius:2.5mm;padding:3mm 5mm}.note p{margin:0 0 2mm;line-height:1.55;color:var(--sec);font-size:7.8pt}.note.plain p{color:var(--ink)}
.note small{font-size:6.4pt;color:var(--mut);font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.tb{width:100%;border-collapse:collapse;font-size:7.4pt}
.tb th{background:var(--card);text-align:left;font-size:6.8pt;padding:2mm 2mm;border:.25mm solid var(--bd);white-space:nowrap}
.tb td{padding:1.8mm 2mm;border:.25mm solid var(--bd);vertical-align:top;line-height:1.4}.tb tbody tr:nth-child(even) td{background:#FAFAFC}
.tb td small{display:block;color:var(--mut);font-size:6.6pt}.tb .n{width:8mm;text-align:center;font-weight:700}.tb .st{width:20mm;font-weight:700}.tb .dt{width:19mm;white-space:nowrap}.tb .du{width:10mm;text-align:center}
.late{color:#DC2626!important;font-weight:700}
.upd{border:.3mm solid var(--bd);border-left:2mm solid var(--u);border-radius:2mm;padding:2.4mm 4mm;background:var(--card);break-inside:avoid}
.uh{display:flex;align-items:center;gap:2.4mm}.uh b{font-size:8.2pt}.uh small{margin-left:auto;color:var(--mut);font-size:6.6pt;white-space:nowrap}
.upd p{margin:1.6mm 0 0;line-height:1.5;color:var(--sec)}.upd img{display:block;max-height:38mm;max-width:70mm;border-radius:1.5mm;margin-top:2mm;border:.25mm solid #CBD5E1}
.gantt{width:100%;border-collapse:collapse;table-layout:fixed;font-size:6.8pt}
.gantt th{background:var(--card);border:.25mm solid var(--bd);padding:0;height:11mm;vertical-align:bottom;text-align:left}
.gantt th.gl{width:68mm;padding:0 2.5mm 2mm;font-size:6.8pt;text-transform:uppercase}.gantt th.gd,.gantt td.gd{width:10mm;text-align:center;color:var(--mut)}
.gantt th.gs{position:relative}.gm,.gk{position:relative;height:5mm}.gm i,.gk i{position:absolute;top:0;font-style:normal;white-space:nowrap}
.gm i{color:var(--acc);font-weight:700;padding:.8mm 1mm;border-left:.25mm solid #CBD5E1;overflow:hidden}.gk i{font-size:5.4pt;color:var(--mut);transform:translateX(-50%);top:1mm}.gk i.wk{color:#94A3B8}
.gtoday{position:absolute;top:-3.6mm;transform:translateX(-50%);background:var(--acc);color:#fff;font-size:5pt;padding:.4mm 1.4mm;border-radius:1mm}
.gantt td{border-bottom:.25mm solid var(--bd);height:6.4mm;padding:0}.gantt tbody tr:nth-child(even) td{background-color:#FAFAFC}
.gantt td.gl{padding:0 2.5mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}.gantt td.gl em{font-style:normal;color:var(--mut);margin-right:1.6mm}
.gantt td.gs{position:relative;border-left:.25mm solid var(--bd)}
.gtl{position:absolute;top:0;bottom:0;width:.5mm;background:var(--acc);opacity:.7}
.bar{position:absolute;top:1.4mm;height:3.6mm;border-radius:1mm;color:#fff;font-size:5.4pt;font-weight:700;display:flex;align-items:center;justify-content:center;min-width:1.2mm}
.bar.late{outline:.5mm solid #EF4444;outline-offset:.3mm}
.signs{display:grid;grid-template-columns:repeat(3,1fr);gap:5mm;margin-top:8mm!important}
.signs>div{border-top:.3mm solid #94A3B8;padding-top:1.6mm}.signs span{display:block;font-size:6.6pt;color:var(--acc);font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.signs b{display:block;min-height:4mm;font-size:8pt;margin-top:8mm}.signs small{color:var(--mut);font-size:6.6pt}
@media print{html{background:#fff}#pages{padding:0}.sheet{margin:0;box-shadow:none;break-after:page}.sheet:last-child{break-after:auto}}
</style></head><body>
<template id="tpl">${head}<div class="body"></div>${foot}</template>
<div id="src" hidden>${blocks.join('\n')}</div>
<div id="pages"></div>
<script>
(function(){
  var src=document.getElementById('src'),pages=document.getElementById('pages'),tpl=document.getElementById('tpl');
  var cur=null,land=false;
  function sheet(l){var s=document.createElement('section');s.className='sheet'+(l?' land':'');s.appendChild(tpl.content.cloneNode(true));pages.appendChild(s);cur=s.querySelector('.body');land=l;return cur;}
  function over(){return cur.scrollHeight>cur.clientHeight+1;}
  sheet(false);
  var blocks=[].slice.call(src.children);
  blocks.forEach(function(b){
    var l=b.classList.contains('land');
    if(l!==land||(b.classList.contains('brk')&&cur.children.length))sheet(l);
    if(b.tagName==='TABLE'&&b.classList.contains('rt')){
      var rows=[].slice.call(b.tBodies[0].rows),head=b.tHead;
      var t=b.cloneNode(false);t.appendChild(head.cloneNode(true));var tb=document.createElement('tbody');t.appendChild(tb);cur.appendChild(t);
      rows.forEach(function(r){tb.appendChild(r);
        if(over()&&tb.rows.length===1&&cur.children.length>1){
          // not even one row fits under what is already on this sheet: take the table (and its heading) over
          var prev=t.previousElementSibling,keep=prev&&prev.classList.contains('sh')?prev:null;
          cur.removeChild(t);if(keep)cur.removeChild(keep);sheet(l);if(keep)cur.appendChild(keep);cur.appendChild(t);return;}
        if(over()&&tb.rows.length>1){tb.removeChild(r);sheet(l);t=b.cloneNode(false);t.appendChild(head.cloneNode(true));tb=document.createElement('tbody');t.appendChild(tb);cur.appendChild(t);tb.appendChild(r);}});
      return;
    }
    cur.appendChild(b);
    if(over()&&cur.children.length>1){
      // a section heading never stays alone at the bottom of a sheet
      var prev=b.previousElementSibling;cur.removeChild(b);
      var keep=prev&&prev.classList.contains('sh')?prev:null;if(keep)cur.removeChild(keep);
      sheet(l);if(keep)cur.appendChild(keep);cur.appendChild(b);
    }
  });
  var all=pages.querySelectorAll('.sheet');
  [].forEach.call(all,function(s,i){s.querySelector('.pg').textContent='Page '+(i+1)+' of '+all.length;});
  document.body.classList.add('ready');
  if(location.search.indexOf('print=1')>=0)setTimeout(function(){window.print();},400);
})();
</script></body></html>`;
}

module.exports = { projectReport };
