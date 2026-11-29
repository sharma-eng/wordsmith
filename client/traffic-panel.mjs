export class TrafficPanel {
  constructor() {
    this.visit = crypto.randomUUID(); this.owner = false;
    this.ready = this.post('/api/traffic/visit').then(data => { this.own = data.is_owner; this.renderDevice(); return data; }).catch(() => null);
    document.getElementById('my-device').onclick = () => this.open();
    document.getElementById('show-traffic').onclick = () => this.open();
    document.getElementById('close-traffic').onclick = () => this.close();
    document.getElementById('refresh-traffic').onclick = () => this.refresh();
    document.getElementById('traffic-modal').addEventListener('click', e => { if (e.target.id === 'traffic-modal') this.close(); });
    document.getElementById('traffic-modal').addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); this.close(); }
      if (e.key === 'Tab') {
        const controls = [...document.getElementById('traffic-modal').querySelectorAll('button,a[href]')].filter(el => !el.disabled && !el.closest('[hidden]'));
        const first = controls[0], last = controls.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  }
  headers() { return { 'X-Spoken-Visit': this.visit }; }
  async post(path, body = {}) {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', signal: globalThis.AbortSignal?.timeout?.(6000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visit_id: this.visit, ...body }) });
    const result = await response.json(); if (!response.ok) throw Error(result.error || 'Traffic data is unavailable.'); return result;
  }
  configure(config) { this.owner = !!config.trafficOwner; document.getElementById('show-traffic').hidden = !this.owner; this.renderDevice(); }
  renderDevice() { document.getElementById('my-device').textContent = this.own ? 'My device · marked' : 'Mark this as my device'; }
  async event(event) { await this.ready; try { await this.post('/api/traffic/recording', { event }); } catch {} }
  open() {
    this.focus = document.activeElement; document.getElementById('view-menu').open = false;
    document.getElementById('traffic-modal').hidden = false; document.getElementById('close-traffic').focus();
    document.getElementById('traffic-signin').hidden = this.owner; document.getElementById('traffic-owner').hidden = !this.owner;
    document.getElementById('traffic-description').textContent = this.owner ? 'Last 30 days. Your marked browsers and automated tests are counted separately.' : 'Sign in as the canvas owner once on this browser to mark it as yours. Other visitors cannot mark devices or see traffic.';
    if (this.owner) this.refresh();
  }
  close() { document.getElementById('traffic-modal').hidden = true; this.focus?.focus?.(); }
  async refresh() {
    const message = document.getElementById('traffic-message'); message.textContent = 'Loading visits…';
    try {
      await this.ready;
      const response = await fetch('/api/traffic', { credentials: 'same-origin', signal: globalThis.AbortSignal?.timeout?.(6000) }), data = await response.json(); if (!response.ok) throw Error(data.error);
      for (const [id, key] of [['traffic-others', 'other_devices'], ['traffic-own', 'own_devices'], ['traffic-drawings', 'other_drawings']]) document.getElementById(id).textContent = String(data.summary[key] || 0);
      message.textContent = `${data.summary.other_visits || 0} visits from other devices · ${data.summary.automated_devices || 0} automated test devices`;
      const list = document.getElementById('traffic-devices'); list.replaceChildren();
      for (const device of data.devices) {
        const row = document.createElement('div'); row.className = 'traffic-device';
        const copy = document.createElement('div'), label = document.createElement('strong'), detail = document.createElement('span');
        label.textContent = `${device.browser} · ${device.system}${device.id === data.current_device ? ' · this browser' : ''}`;
        detail.textContent = `${device.device}${device.country ? ' · ' + device.country : ''} · ${device.visits} visits · ${device.drawings} drawing requests · last ${new Date(device.last_seen).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
        copy.append(label, detail); row.append(copy);
        const action = document.createElement('button'); action.className = 'text-control';
        action.textContent = device.is_automated ? 'Automated test' : device.is_owner ? 'Yours ✓' : 'Mark as mine';
        action.disabled = !!device.is_automated || device.id === data.current_device;
        action.title = device.is_owner ? 'Count this browser as another device' : 'Exclude this browser from other-device traffic';
        action.onclick = async () => { action.disabled = true; try { await this.post('/api/traffic/mine', { device_id: device.id, is_owner: !device.is_owner }); await this.refresh(); } catch (e) { message.textContent = e.message; action.disabled = false; } };
        row.append(action); list.append(row);
      }
      if (!data.devices.length) message.textContent = 'No visits recorded yet. Tracking starts with this update.';
    } catch (error) { message.textContent = error.message || 'Could not load traffic. Try again.'; }
  }
}
