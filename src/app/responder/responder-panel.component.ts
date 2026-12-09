import { Component, EventEmitter, OnInit, Output, signal } from '@angular/core';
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
  reporter_name: string | null;
  reporter_phone: string | null;
  reporter_barangay: string | null;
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

@Component({
  selector: 'app-responder-panel',
  standalone: true,
  imports: [IonButton, IonButtons, IonContent, IonHeader, IonInput, IonTitle, IonToolbar, DatePipe],
  template: `
    <ion-header>
      <ion-toolbar color="primary">
        <ion-title>{{ userId() ? 'Responder' : 'Responder login' }}</ion-title>
        <ion-buttons slot="end">
          @if (userId()) {
            <ion-button (click)="signOut()">Log out</ion-button>
          }
          <ion-button (click)="closed.emit()">Close</ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      @if (!userId()) {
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

            <div class="row">
              <ion-button size="small" fill="outline" (click)="locate.emit({ lat: r.lat, lng: r.lng })">
                📍 Show on map
              </ion-button>
              @if (r.photo_path && !photos()[r.id]) {
                <ion-button size="small" fill="outline" (click)="showPhoto(r)">🖼️ Photo</ion-button>
              }
            </div>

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
      .muted { color: #5f6368; }
      .tabs { display: flex; gap: 6px; margin-bottom: 10px; }
      .tabs button { flex: 1; padding: 8px; border: 1px solid #dadce0; border-radius: 10px; background: #fff; color: #202124; font-size: 14px; }
      .tabs button.on { background: #14213d; color: #fff; border-color: #14213d; }
      .card { border: 1px solid #dadce0; border-radius: 12px; padding: 10px 12px; margin-bottom: 10px; background: #fff; color: #202124; }
      .top { display: flex; justify-content: space-between; align-items: center; font-size: 16px; }
      .meta { font-size: 12px; color: #5f6368; margin: 2px 0 6px; }
      .desc { margin: 6px 0; font-size: 14px; }
      .who { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: #f1f3f4; font-size: 14px; }
      .anon { margin: 4px 0; font-size: 12px; color: #5f6368; }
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
  userId = signal<string | null>(null);
  tab = signal<Tab>('pending');
  reports = signal<ReviewReport[]>([]);
  photos = signal<Record<string, string>>({});

  constructor(private sb: SupabaseService) {}

  async ngOnInit() {
    const { data } = await this.sb.client.auth.getSession();
    const uid = data.session?.user.id ?? null;
    if (uid && (await this.isResponder(uid))) {
      this.userId.set(uid);
      await this.loadReports();
      this.loggedIn.emit(); // already logged in from an earlier visit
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

  private async isResponder(uid: string): Promise<boolean> {
    const { data } = await this.sb.client
      .from('profiles')
      .select('role')
      .eq('id', uid)
      .maybeSingle();
    return data?.role === 'responder' || data?.role === 'admin';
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
    if (!(await this.isResponder(data.user.id))) {
      await this.sb.client.auth.signOut();
      this.error.set('This account is not set up as a responder.');
      this.busy.set(false);
      return;
    }
    this.userId.set(data.user.id);
    this.password.set('');
    this.busy.set(false);
    await this.loadReports();
    this.loggedIn.emit();
  }

  async signOut() {
    await this.sb.client.auth.signOut();
    this.userId.set(null);
    this.reports.set([]);
    this.photos.set({});
  }

  setTab(t: Tab) {
    this.tab.set(t);
    this.loadReports();
  }

  async loadReports() {
    this.loading.set(true);
    this.error.set('');
    const { data, error } = await this.sb.client
      .from('reports')
      .select(
        'id,type,description,lat,lng,status,created_at,photo_path,location_source,accuracy_m,channel,' +
          'reporter_name,reporter_phone,reporter_barangay',
      )
      .in('status', TAB_STATUSES[this.tab()])
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      this.error.set('Could not load reports: ' + error.message);
      this.reports.set([]);
    } else {
      this.reports.set((data ?? []) as unknown as ReviewReport[]);
    }
    this.loading.set(false);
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
      patch['verified_by'] = this.userId();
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
    // it moves to another tab, so take it off this list
    this.reports.update(list => list.filter(x => x.id !== r.id));
  }
}