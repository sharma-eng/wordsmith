import type { UiStore } from './ui/store.ts';
import type { TrafficDevice, TrafficView } from './ui/types.ts';

interface TrafficResponse {
  summary: TrafficView['summary'];
  devices: TrafficDevice[];
  current_device: string;
}

export class TrafficController {
  private readonly ui: UiStore;
  private readonly visitId = crypto.randomUUID();
  private readonly registrationPromise: Promise<unknown>;
  private isDisposed = false;
  private readonly requests = new AbortController();

  constructor(ui: UiStore) {
    this.ui = ui;
    this.registrationPromise = this.sendEvent<{ is_owner: boolean }>('/api/traffic/visit')
      .then((result) => this.update({ isOwnDevice: result.is_owner }))
      .catch(() => {});
  }

  private update(changes: Partial<TrafficView>) {
    if (!this.isDisposed)
      this.ui.update({ traffic: { ...this.ui.getSnapshot().traffic, ...changes } });
  }

  getRequestHeaders() {
    return { 'X-Spoken-Visit': this.visitId };
  }

  private async sendEvent<Result>(
    path: string,
    details: Record<string, unknown> = {},
  ): Promise<Result> {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      signal: AbortSignal.any([this.requests.signal, AbortSignal.timeout(6000)]),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visit_id: this.visitId, ...details }),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Traffic data is unavailable.');
    return result as Result;
  }

  configureTrafficControls(config: { trafficOwner?: boolean }) {
    this.update({ isOwner: !!config.trafficOwner });
  }

  async recordRecordingEvent(event: string) {
    await this.registrationPromise;
    try {
      await this.sendEvent('/api/traffic/recording', { event });
    } catch {}
  }

  openTrafficDialog() {
    this.ui.update({ isViewMenuOpen: false });
    this.update({ isOpen: true });
    if (this.ui.getSnapshot().traffic.isOwner) void this.refreshTrafficCounts();
  }

  closeTrafficDialog() {
    this.update({ isOpen: false });
  }

  async refreshTrafficCounts() {
    this.update({ isLoading: true, message: 'Loading visits…' });
    try {
      await this.registrationPromise;
      const response = await fetch('/api/traffic', {
        credentials: 'same-origin',
        signal: AbortSignal.any([this.requests.signal, AbortSignal.timeout(6000)]),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Could not load traffic.');
      const traffic = result as TrafficResponse;
      const message = traffic.devices.length
        ? `${traffic.summary.other_visits || 0} visits from other devices · ${traffic.summary.automated_devices || 0} automated test devices`
        : 'No visits recorded yet. Tracking starts with this update.';
      this.update({
        summary: traffic.summary,
        devices: traffic.devices,
        currentDeviceId: traffic.current_device,
        message,
      });
    } catch (error) {
      this.update({
        message: error instanceof Error ? error.message : 'Could not load traffic. Try again.',
      });
    } finally {
      this.update({ isLoading: false });
    }
  }

  async markOwnDevice(device: TrafficDevice) {
    if (device.is_automated || device.id === this.ui.getSnapshot().traffic.currentDeviceId) return;
    try {
      await this.sendEvent('/api/traffic/mine', {
        device_id: device.id,
        is_owner: !device.is_owner,
      });
      await this.refreshTrafficCounts();
    } catch (error) {
      this.update({
        message: error instanceof Error ? error.message : 'Could not update this device.',
      });
    }
  }

  dispose() {
    this.isDisposed = true;
    this.requests.abort();
  }
}
