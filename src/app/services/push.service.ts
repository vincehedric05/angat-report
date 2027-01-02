import { Injectable, InjectionToken, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { PushNotifications, PushNotificationsPlugin } from '@capacitor/push-notifications';
import { AuthService } from './auth.service';
import { SupabaseService } from './supabase.service';
import { PUSH_TOKEN_KEY } from '../storage-keys';

// null in a web browser, where the phone plugin does not exist
export const PUSH_PLUGIN = new InjectionToken<PushNotificationsPlugin | null>('PUSH_PLUGIN', {
  providedIn: 'root',
  factory: () => (Capacitor.isNativePlatform() ? PushNotifications : null),
});

// must match CHANNEL in supabase/functions/notify-staff
const CHANNEL = 'reports';

// Alerts for staff about new and forwarded reports. Only a phone with a staff login asks for
// permission and gets a push id; a resident's phone never does.
@Injectable({ providedIn: 'root' })
export class PushService {
  status = signal<'off' | 'on' | 'denied' | 'failed'>('off');
  tapped = signal<string | null>(null); // report id of the alert the person tapped
  received = signal(0); // goes up when an alert arrives while the app is open

  private plugin = inject(PUSH_PLUGIN);
  private auth = inject(AuthService);
  private sb = inject(SupabaseService);
  private router = inject(Router);
  private last: Promise<void> = Promise.resolve();

  constructor() {
    const plugin = this.plugin;
    if (!plugin) return;

    plugin.addListener('registration', t => this.saveToken(t.value));
    plugin.addListener('registrationError', e => {
      console.error('Push registration failed', e.error);
      this.status.set('failed');
    });
    plugin.addListener('pushNotificationReceived', () => this.received.update(n => n + 1));
    plugin.addListener('pushNotificationActionPerformed', async a => {
      const id = a.notification.data?.report_id;
      if (!id) return;
      await this.router.navigate(['/home']);
      this.tapped.set(String(id));
    });

    // runs at start, after a login and after a logout
    effect(() => {
      if (!this.auth.ready()) return;
      this.auth.isStaff();
      this.auth.userId();
      untracked(() => this.sync(true));
    });
    // try again after the person changed the phone's settings or got a connection back;
    // without asking, because closing the permission question also counts as coming back
    App.addListener('resume', () => this.sync(false));
  }

  // one at a time, so a quick logout and login cannot overtake each other
  private sync(ask: boolean) {
    this.last = this.last
      .then(() => this.apply(ask))
      .catch(e => {
        console.error('Push setup failed', e);
        this.status.set('failed');
      });
    return this.last;
  }

  private async apply(ask: boolean) {
    const plugin = this.plugin;
    if (!plugin || !this.auth.ready()) return;

    if (this.auth.isStaff()) {
      if (!ask && this.status() === 'on') return;
      let { receive } = await plugin.checkPermissions();
      if (receive !== 'granted' && ask) ({ receive } = await plugin.requestPermissions());
      if (receive !== 'granted') {
        this.status.set('denied');
        return;
      }
      await plugin.createChannel({
        id: CHANNEL,
        name: 'New reports',
        description: 'New and forwarded emergency reports for your department',
        importance: 5,
        visibility: 1,
        vibration: true,
      });
      await plugin.register(); // the answer arrives in the registration listener
    } else if (!this.auth.userId()) {
      // logged out: this phone must stop getting alerts. Without a connection the id stays
      // saved, so the next start or resume tries again.
      this.status.set('off');
      const token = localStorage.getItem(PUSH_TOKEN_KEY);
      if (!token) return;
      await plugin.unregister();
      const { error } = await this.sb.client.rpc('forget_device', { p_token: token });
      if (!error) localStorage.removeItem(PUSH_TOKEN_KEY);
    }
  }

  private async saveToken(token: string) {
    if (!this.auth.isStaff()) return;
    localStorage.setItem(PUSH_TOKEN_KEY, token);
    const { error } = await this.sb.client.rpc('register_device', { p_token: token });
    if (error) console.error('Could not save this phone for alerts', error.message);
    this.status.set(error ? 'failed' : 'on');
  }
}
