import { Component, EventEmitter, OnInit, Output, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonInput,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { SupabaseService } from '../services/supabase.service';
import { AuthService } from '../services/auth.service';
import { PushService } from '../services/push.service';

interface ReviewReport {
  id: string;
  type: string;
  description: string | null;
  lat: number;
  lng: number;
  status: string;
  created_at: string;
  photo_path: string | null;
  location_source: string;
  accuracy_m: number | null;
  channel: string;
  assigned_agency: string | null;
  reporter_name: string | null;
  reporter_phone: string | null;
  reporter_barangay: string | null;
}

interface HistoryItem {
  action: string;
  agency: string | null;
  note: string | null;
  created_at: string;
  name: string;
}

type Tab = 'pending' | 'active' | 'closed';

const TAB_STATUSES: Record<Tab, string[]> = {
  pending: ['pending'],
  active: ['verified', 'responding'],
  closed: ['resolved', 'rejected'],
};

const TYPE_LABEL: Record<string, string> = {
  fire: '🔥 Fire',
  accident: '🚗 Accident',
  flood: '🌊 Flood',
  landslide: '⛰️ Landslide',
  medical: '🚑 Medical',
  crime: '🚨 Crime',
  other: '⚠️ Other',
};

// what is written in the response record for each new status
const STATUS_ACTION: Record<string, string> = {
  verified: 'verified',
  rejected: 'rejected',
  responding: 'responding',
  resolved: 'resolved',
  pending: 'reopened',
};

const AGENCIES = ['MDRRMO', 'Fire', 'Police', 'Health'];

@Component({
  selector: 'app-responder-panel',
  standalone: true,
  imports: [IonButton, IonButtons, IonContent, IonHeader, IonInput, IonTitle, IonToolbar, DatePipe],
  template: `
    <ion-header>
      <ion-toolbar color="primary">
        <ion-title>{{ auth.isStaff() ? 'Responder' : 'Responder login' }}</ion-title>
        <ion-buttons slot="end">
          @if (auth.isStaff()) {
            <ion-button (click)="signOut()">Log out</ion-button>
          }
          <ion-button (click)="closed.emit()">Close</ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      @if (!auth.ready()) {
        <p class="muted">Checking login…</p>
      } @else if (!auth.isStaff()) {
        <ion-input
          label="Email"
          labelPlacement="floating"
          fill="outline"
          type="email"
          (ionInput)="email.set($any($event).detail.value ?? '')"
        ></ion-input>
        <ion-input
          class="gap"
          label="Password"
          labelPlacement="floating"
          fill="outline"
          type="password"
          (ionInput)="password.set($any($event).detail.value ?? '')"
        ></ion-input>

        @if (error()) {
          <div class="err">{{ error() }}</div>
        }

        <ion-button class="gap" expand="block" [disabled]="busy()" (click)="signIn()">
          {{ busy() ? 'Signing in…' : 'Log in' }}
        </ion-button>
      } @else {
        @if (push.status() === 'denied') {
          <div class="warn">
            Alerts are off on this phone. Turn on notifications for Angat Report in the phone's
            settings, then come back here.
          </div>
        } @else if (push.status() === 'failed') {
          <div class="warn">
            This phone could not be set up for alerts. Check the internet connection, then reopen
            the app.
          </div>
        }

        <div class="tabs">
          @for (t of tabs; track t.key) {
            <button [class.on]="tab() === t.key" (click)="setTab(t.key)">{{ t.label }}</button>
          }
        </div>

        @if (error()) {
          <div class="err">{{ error() }}</div>
        }

        @if (loading()) {
          <p class="muted">Loading…</p>
        } @else if (reports().length === 0) {
          <p class="muted">No reports here.</p>
        }

        @for (r of reports(); track r.id) {
          <div class="card">
            <div class="top">
              <b>{{ label(r.type) }}</b>
              <span class="chip" [attr.data-s]="r.status">{{ r.status }}</span>
            </div>
            <div class="meta">
              {{ r.created_at | date: 'short' }} · {{ r.channel }} ·
              {{ r.location_source === 'gps' ? 'GPS ±' + (r.accuracy_m ?? '?') + ' m' : 'set on map' }}
            </div>
            @if (r.description) {
              <div class="desc">{{ r.description }}</div>
            }

            @if (r.assigned_agency) {
              <div class="assigned">Assigned to <b>{{ r.assigned_agency }}</b></div>
            }

            @if (r.reporter_name || r.reporter_phone || r.reporter_barangay) {
              <div class="who">
                <div>
                  👤 {{ r.reporter_name || 'No name' }}
                  @if (r.reporter_barangay) { · {{ r.reporter_barangay }} }
                </div>
                @if (r.reporter_phone) {
                  <div class="row">
                    <ion-button size="small" color="success" (click)="callReporter(r.reporter_phone)">
                      📞 {{ r.reporter_phone }}
                    </ion-button>
                    <ion-button size="small" fill="outline" (click)="textReporter(r.reporter_phone)">
                      💬 Text
                    </ion-button>
                  </div>
                }
              </div>
            } @else {
              <div class="anon">Anonymous reporter</div>
            }

            @if (photos()[r.id]) {
              <img [src]="photos()[r.id]" alt="Report photo" />
            }

            @if (history()[r.id]?.length) {
              <div class="hist">
                @for (h of history()[r.id]; track $index) {
                  <div>
                    • <b>{{ h.action }}</b> · {{ h.name || 'staff' }}
                    @if (h.agency) { ({{ h.agency }}) }
                    · {{ h.created_at | date: 'short' }}
                    @if (h.note) { — {{ h.note }} }
                  </div>
                }
              </div>
            }

            <textarea
              class="noteinput"
              rows="2"
              maxlength="300"
              placeholder="Optional note for the record"
              [value]="notes()[r.id] ?? ''"
              (input)="setNote(r.id, $any($event.target).value)"
            ></textarea>

            <div class="row">
              <ion-button size="small" fill="outline" (click)="locate.emit({ lat: r.lat, lng: r.lng })">
                📍 Show on map
              </ion-button>
              @if (r.photo_path && !photos()[r.id]) {
                <ion-button size="small" fill="outline" (click)="showPhoto(r)">🖼️ Photo</ion-button>
              }
              @if (r.status !== 'rejected' && r.status !== 'resolved') {
                <ion-button size="small" fill="outline" (click)="toggleAssign(r.id)">
                  🏷️ Assign
                </ion-button>
              }
            </div>

            @if (assigning() === r.id) {
              <div class="row">
                @for (a of agencies; track a) {
                  <ion-button size="small" color="tertiary" (click)="assign(r, a)">{{ a }}</ion-button>
                }
              </div>
            }

            <div class="row">
              @for (a of actions(r.status); track a.status) {
                <ion-button size="small" [color]="a.color" (click)="setStatus(r, a.status)">
                  {{ a.label }}
                </ion-button>
              }
            </div>
          </div>
        }
      }
    </ion-content>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; height: 100%; }
      .gap { margin-top: 12px; }
      .err { margin: 10px 0; padding: 8px 10px; border-radius: 8px; background: #fdecea; color: #b71c1c; font-size: 14px; }
      .warn { margin: 0 0 10px; padding: 8px 10px; border-radius: 8px; background: #fff3cd; color: #5c4400; font-size: 14px; }
      .muted { color: #5f6368; }
      .tabs { display: flex; gap: 6px; margin-bottom: 10px; }
      .tabs button { flex: 1; padding: 8px; border: 1px solid #dadce0; border-radius: 10px; background: #fff; color: #202124; font-size: 14px; }
      .tabs button.on { background: #14213d; color: #fff; border-color: #14213d; }
      .card { border: 1px solid #dadce0; border-radius: 12px; padding: 10px 12px; margin-bottom: 10px; background: #fff; color: #202124; }
      .top { display: flex; justify-content: space-between; align-items: center; font-size: 16px; }
      .meta { font-size: 12px; color: #5f6368; margin: 2px 0 6px; }
      .desc { margin: 6px 0; font-size: 14px; }
      .assigned { margin: 4px 0; font-size: 13px; color: #1a4fa0; }
      .who { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: #f1f3f4; font-size: 14px; }
      .anon { margin: 4px 0; font-size: 12px; color: #5f6368; }
      .hist { margin: 8px 0; padding: 8px 10px; border-radius: 8px; background: #f8f9fb; font-size: 12px; color: #3c4043; }
      .hist div { padding: 2px 0; }
      .noteinput { width: 100%; box-sizing: border-box; margin-top: 8px; padding: 8px; border: 1px solid #dadce0; border-radius: 8px; font-size: 14px; font-family: inherit; resize: vertical; }
      .chip { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: #eee; text-transform: capitalize; }
      .chip[data-s='pending'] { background: #fff3cd; }
      .chip[data-s='verified'] { background: #d1e7dd; }
      .chip[data-s='responding'] { background: #cfe2ff; }
      .chip[data-s='rejected'] { background: #f8d7da; }
      img { width: 100%; max-height: 220px; object-fit: cover; border-radius: 10px; margin: 6px 0; }
      .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    `,
  ],
})
export class ResponderPanelComponent implements OnInit {
  @Output() closed = new EventEmitter<void>();
  @Output() locate = new EventEmitter<{ lat: number; lng: number }>();
  @Output() loggedIn = new EventEmitter<void>();

  readonly agencies = AGENCIES;
  readonly tabs: { key: Tab; label: string }[] = [
    { key: 'pending', label: 'Pending' },
    { key: 'active', label: 'Active' },
    { key: 'closed', label: 'Closed' },
  ];

  email = signal('');
  password = signal('');
  busy = signal(false);
  loading = signal(false);
  error = signal('');
  tab = signal<Tab>('pending');
  reports = signal<ReviewReport[]>([]);
  photos = signal<Record<string, string>>({});
  notes = signal<Record<string, string>>({});
  history = signal<Record<string, HistoryItem[]>>({});
  assigning = signal<string | null>(null);
  readonly push = inject(PushService);

  constructor(
    private sb: SupabaseService,
    public auth: AuthService,
  ) {
    // a tapped alert: open the tab that holds the report
    effect(() => {
      const id = this.push.tapped();
      if (id && this.auth.isStaff()) untracked(() => this.showTapped(id));
    });
    // an alert arrived while the list is open
    let seen = this.push.received();
    effect(() => {
      const n = this.push.received();
      if (n === seen) return;
      seen = n;
      untracked(() => {
        if (this.auth.isStaff() && this.tab() === 'pending') this.loadReports();
      });
    });
  }

  async ngOnInit() {
    // wait for the saved login to be checked, then load the list if it is a responder
    await this.auth.whenReady();
    if (this.auth.isStaff()) {
      await this.loadReports();
      this.loggedIn.emit();
    }
  }

  label(type: string) {
    return TYPE_LABEL[type] ?? type;
  }

  // opens the phone's dialer / messages app with the reporter's number
  callReporter(phone: string) {
    window.location.href = `tel:${phone.replace(/\s+/g, '')}`;
  }

  textReporter(phone: string) {
    window.location.href = `sms:${phone.replace(/\s+/g, '')}`;
  }

  async signIn() {
    this.error.set('');
    this.busy.set(true);
    const { data, error } = await this.sb.client.auth.signInWithPassword({
      email: this.email().trim(),
      password: this.password(),
    });
    if (error || !data.user) {
      this.error.set('Wrong email or password.');
      this.busy.set(false);
      return;
    }
    await this.auth.apply(data.user.id);
    if (!this.auth.isStaff()) {
      await this.auth.signOut();
      this.error.set('This account is not set up as a responder.');
      this.busy.set(false);
      return;
    }
    this.password.set('');
    this.busy.set(false);
    await this.loadReports();
    this.loggedIn.emit();
  }

  async signOut() {
    await this.auth.signOut();
    this.reports.set([]);
    this.photos.set({});
    this.history.set({});
  }

  setTab(t: Tab) {
    this.tab.set(t);
    this.loadReports();
  }

  // shows the report of a tapped alert at the top of its tab
  private async showTapped(id: string) {
    this.push.tapped.set(null);
    const { data } = await this.sb.client.from('reports').select('status').eq('id', id).maybeSingle();
    const tab = this.tabs.find(t => TAB_STATUSES[t.key].includes(data?.status))?.key;
    this.tab.set(tab ?? 'pending');
    await this.loadReports();
    this.reports.update(list => [...list.filter(r => r.id === id), ...list.filter(r => r.id !== id)]);
  }

  async loadReports() {
    const tab = this.tab();
    this.loading.set(true);
    this.error.set('');
    const { data, error } = await this.sb.client
      .from('reports')
      .select(
        'id,type,description,lat,lng,status,created_at,photo_path,location_source,accuracy_m,channel,' +
          'assigned_agency,reporter_name,reporter_phone,reporter_barangay',
      )
      .in('status', TAB_STATUSES[tab])
      .order('created_at', { ascending: false })
      .limit(100);
    if (tab !== this.tab()) return; // another tab was opened meanwhile and loads its own list
    if (error) {
      this.error.set('Could not load reports: ' + error.message);
      this.reports.set([]);
      this.history.set({});
    } else {
      const rows = (data ?? []) as unknown as ReviewReport[];
      this.reports.set(rows);
      await this.loadHistory(rows.map(r => r.id));
    }
    this.loading.set(false);
  }

  // the response record of the reports on screen
  private async loadHistory(ids: string[]) {
    if (!ids.length) {
      this.history.set({});
      return;
    }
    const { data } = await this.sb.client
      .from('responses')
      .select('report_id, action, agency, note, created_at, profiles(display_name)')
      .in('report_id', ids)
      .order('created_at', { ascending: true });

    const map: Record<string, HistoryItem[]> = {};
    for (const row of (data ?? []) as any[]) {
      const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      (map[row.report_id] ??= []).push({
        action: row.action,
        agency: row.agency,
        note: row.note,
        created_at: row.created_at,
        name: p?.display_name ?? '',
      });
    }
    this.history.set(map);
  }

  async showPhoto(r: ReviewReport) {
    if (!r.photo_path) return;
    const { data, error } = await this.sb.client.storage
      .from('report-photos')
      .createSignedUrl(r.photo_path, 300); // link works for 5 minutes
    if (error || !data) {
      this.error.set('Could not open the photo.');
      return;
    }
    this.photos.update(p => ({ ...p, [r.id]: data.signedUrl }));
  }

  // ---------- notes, assigning, status ----------
  setNote(id: string, value: string) {
    this.notes.update(n => ({ ...n, [id]: value }));
  }

  private takeNote(id: string): string {
    const text = (this.notes()[id] ?? '').trim();
    this.notes.update(n => ({ ...n, [id]: '' }));
    return text;
  }

  toggleAssign(id: string) {
    this.assigning.update(cur => (cur === id ? null : id));
  }

  // writes one row of the response record
  private async log(reportId: string, action: string, note: string, agency?: string) {
    const { error } = await this.sb.client.from('responses').insert({
      report_id: reportId,
      user_id: this.auth.userId(),
      action,
      agency: agency ?? (this.auth.profile()?.agency || null),
      note: note || null,
    });
    if (error) this.error.set('Saved, but the history entry failed: ' + error.message);
  }

  async assign(r: ReviewReport, agency: string) {
    this.error.set('');
    if (!this.auth.canSeeAll() && !(this.notes()[r.id] ?? '').trim()) {
      this.error.set('Add a note that says why you are forwarding this report.');
      return;
    }
    // the server moves the report and writes the history entry together
    const { error } = await this.sb.client.rpc('forward_report', {
      p_report_id: r.id,
      p_agency: agency,
      p_note: this.notes()[r.id] ?? '',
    });
    if (error) {
      this.error.set('Could not assign the report. Check that your account is a responder.');
      return;
    }
    this.takeNote(r.id);
    this.assigning.set(null);
    // a responder no longer sees a report that now belongs to another department
    const keeps = this.auth.canSeeAll() || this.auth.profile()?.agency === agency;
    this.reports.update(list =>
      keeps
        ? list.map(x => (x.id === r.id ? { ...x, assigned_agency: agency } : x))
        : list.filter(x => x.id !== r.id),
    );
    await this.loadHistory(this.reports().map(x => x.id));
  }

  actions(status: string) {
    switch (status) {
      case 'pending':
        return [
          { label: 'Verify', status: 'verified', color: 'success' },
          { label: 'Reject', status: 'rejected', color: 'danger' },
        ];
      case 'verified':
        return [
          { label: 'Responding', status: 'responding', color: 'primary' },
          { label: 'Resolve', status: 'resolved', color: 'success' },
        ];
      case 'responding':
        return [{ label: 'Resolve', status: 'resolved', color: 'success' }];
      default:
        return [{ label: 'Reopen', status: 'pending', color: 'medium' }];
    }
  }

  async setStatus(r: ReviewReport, status: string) {
    this.error.set('');
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status };
    if (status === 'verified') {
      patch['verified_by'] = this.auth.userId();
      patch['verified_at'] = now;
    }
    if (status === 'resolved') patch['resolved_at'] = now;
    if (status === 'pending') {
      patch['verified_at'] = null;
      patch['resolved_at'] = null;
    }

    const { data, error } = await this.sb.client
      .from('reports')
      .update(patch)
      .eq('id', r.id)
      .select('id');

    if (error || !data || data.length === 0) {
      this.error.set('Could not update the report. Check that your account is a responder.');
      return;
    }

    await this.log(r.id, STATUS_ACTION[status] ?? status, this.takeNote(r.id));
    // it moves to another tab, so take it off this list
    this.reports.update(list => list.filter(x => x.id !== r.id));
  }
}