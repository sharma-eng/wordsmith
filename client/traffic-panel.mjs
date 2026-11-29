export class TrafficPanel {
  constructor() {
    this.visitId = crypto.randomUUID();
    this.isOwner = false;
    this.registrationPromise = this.sendTrafficEvent('/api/traffic/visit')
      .then((data) => {
        this.isOwnDevice = data.is_owner;
        this.updateDeviceLabel();
        return data;
      })
      .catch(() => null);
    document.getElementById('my-device').onclick = () => this.openTrafficDialog();
    document.getElementById('show-traffic').onclick = () => this.openTrafficDialog();
    document.getElementById('close-traffic').onclick = () => this.closeTrafficDialog();
    document.getElementById('refresh-traffic').onclick = () => this.refreshTrafficCounts();
    document.getElementById('traffic-modal').addEventListener('click', (event) => {
      if (event.target.id === 'traffic-modal') this.closeTrafficDialog();
    });
    document.getElementById('traffic-modal').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.closeTrafficDialog();
      }
      if (event.key === 'Tab') {
        const controls = [
          ...document.getElementById('traffic-modal').querySelectorAll('button,a[href]'),
        ].filter((control) => !control.disabled && !control.closest('[hidden]'));
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });
  }
  getRequestHeaders() {
    return {
      'X-Spoken-Visit': this.visitId,
    };
  }
  async sendTrafficEvent(path, body = {}) {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      signal: globalThis.AbortSignal?.timeout?.(6000),
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        visit_id: this.visitId,
        ...body,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Traffic data is unavailable.');
    return result;
  }
  configureTrafficControls(config) {
    this.isOwner = !!config.trafficOwner;
    document.getElementById('show-traffic').hidden = !this.isOwner;
    this.updateDeviceLabel();
  }
  updateDeviceLabel() {
    document.getElementById('my-device').textContent = this.isOwnDevice
      ? 'My device · marked'
      : 'Mark this as my device';
  }
  async recordRecordingEvent(event) {
    await this.registrationPromise;
    try {
      await this.sendTrafficEvent('/api/traffic/recording', {
        event,
      });
    } catch {}
  }
  openTrafficDialog() {
    this.elementFocusedBeforeDialog = document.activeElement;
    document.getElementById('view-menu').open = false;
    document.getElementById('traffic-modal').hidden = false;
    document.getElementById('close-traffic').focus();
    document.getElementById('traffic-signin').hidden = this.isOwner;
    document.getElementById('traffic-owner').hidden = !this.isOwner;
    document.getElementById('traffic-description').textContent = this.isOwner
      ? 'Last 30 days. Your marked browsers and automated tests are counted separately.'
      : 'Sign in as the canvas owner once on this browser to mark it as yours. Other visitors cannot mark devices or see traffic.';
    if (this.isOwner) this.refreshTrafficCounts();
  }
  closeTrafficDialog() {
    document.getElementById('traffic-modal').hidden = true;
    this.elementFocusedBeforeDialog?.focus?.();
  }
  async refreshTrafficCounts() {
    const message = document.getElementById('traffic-message');
    message.textContent = 'Loading visits…';
    try {
      await this.registrationPromise;
      const response = await fetch('/api/traffic', {
        credentials: 'same-origin',
        signal: globalThis.AbortSignal?.timeout?.(6000),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      for (const [id, key] of [
        ['traffic-others', 'other_devices'],
        ['traffic-own', 'own_devices'],
        ['traffic-drawings', 'other_drawings'],
      ])
        document.getElementById(id).textContent = String(data.summary[key] || 0);
      message.textContent = `${data.summary.other_visits || 0} visits from other devices · ${data.summary.automated_devices || 0} automated test devices`;
      const list = document.getElementById('traffic-devices');
      list.replaceChildren();
      for (const device of data.devices) {
        const row = document.createElement('div');
        row.className = 'traffic-device';
        const copy = document.createElement('div');
        const label = document.createElement('strong');
        const detail = document.createElement('span');
        label.textContent = `${device.browser} · ${device.system}${device.id === data.current_device ? ' · this browser' : ''}`;
        detail.textContent = `${device.device}${device.country ? ' · ' + device.country : ''} · ${device.visits} visits · ${device.drawings} drawing requests · last ${new Date(
          device.last_seen,
        ).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })}`;
        copy.append(label, detail);
        row.append(copy);
        const action = document.createElement('button');
        action.className = 'text-control';
        action.textContent = device.is_automated
          ? 'Automated test'
          : device.is_owner
            ? 'Yours ✓'
            : 'Mark as mine';
        action.disabled = !!device.is_automated || device.id === data.current_device;
        action.title = device.is_owner
          ? 'Count this browser as another device'
          : 'Exclude this browser from other-device traffic';
        action.onclick = async () => {
          action.disabled = true;
          try {
            await this.sendTrafficEvent('/api/traffic/mine', {
              device_id: device.id,
              is_owner: !device.is_owner,
            });
            await this.refreshTrafficCounts();
          } catch (event) {
            message.textContent = event.message;
            action.disabled = false;
          }
        };
        row.append(action);
        list.append(row);
      }
      if (!data.devices.length)
        message.textContent = 'No visits recorded yet. Tracking starts with this update.';
    } catch (error) {
      message.textContent = error.message || 'Could not load traffic. Try again.';
    }
  }
}
