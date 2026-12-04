import { esc } from './util.ts';

export function activityPanel(stationId = '', overview = false) {
  return `<section class="activity-panel" id="${overview ? 'overview-activity' : 'station-activity'}" data-station-activity="${esc(stationId)}"${overview ? ' data-overview-activity="true"' : ''}>
  <header class="activity-header">
    <div class="activity-heading"><div class="activity-kicker"><span></span> Station activity</div>
      <h2>${overview ? '<a data-activity-title href="/stations">Activity</a>' : 'Activity map'}</h2>
    </div>
    <div class="activity-tools">${overview ? '<a class="activity-all" href="/stations">All stations →</a>' : ''}
      <div class="activity-window" role="group" aria-label="Activity window">${['1m', '10m', '1h', '1d'].map(window => `<button type="button" class="secondary" data-activity-window="${window}" aria-pressed="${window === '10m'}">${window}</button>`).join('')}</div>
    </div>
  </header>
  <div class="activity-meta">
    <div class="activity-legend" aria-label="Connection types"><span data-link="dispatch">Dispatch</span><span data-link="report">Report</span><span data-link="cue">Cue</span></div>
    <div class="activity-batch" data-activity-status role="status">Loading activity…</div>
  </div>
  <p class="activity-empty" data-activity-empty hidden></p>
  <div class="activity-scene">
    <div class="activity-stage" data-activity-stage hidden>
      <svg class="activity-edges" data-activity-edges aria-hidden="true"><g data-activity-trails></g><g data-activity-pulses></g></svg>
      <div class="activity-nodes" data-activity-nodes><div class="activity-hub"></div><div class="activity-agent-lanes"><div class="activity-lane"></div><div class="activity-lane"></div></div></div>
    </div>
  </div>
  <p class="activity-map-note">Shows activity between the master and role sessions. Click a session row to chat; click the button on its right to open its details in a new tab.</p>
</section>`;
}
