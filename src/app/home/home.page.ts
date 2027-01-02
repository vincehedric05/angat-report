import {
  Component,
  AfterViewInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  signal,
  computed,
  effect,
  inject,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  IonContent,
  IonButton,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonMenu,
  IonModal,
  IonTextarea,
  IonInput,
  IonSelect,
  IonSelectOption,
  IonToggle,
  MenuController,
} from '@ionic/angular';
import { App } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import * as L from 'leaflet';
import { leafletLayer } from 'protomaps-leaflet';
import { WeatherService, WeatherData } from '../services/weather.service';
import { AuthService } from '../services/auth.service';
import { SupabaseService } from '../services/supabase.service';
import { PushService } from '../services/push.service';
import { ResponderPanelComponent } from '../responder/responder-panel.component';
import { servePmtilesFromMemory } from '../pmtiles-memory';
import { BARANGAYS } from '../barangays';
import { PROFILE_KEY } from '../storage-keys';
import { Delivery, OUTSIDE_MSG, deliver, resultMessage } from '../report-sender';
import {
  REPORT_API_URL,
  FACEBOOK_RELAY_URL,
  REPORT_SMS_NUMBER,
  TEST_MODE,
  EMERGENCY_CONTACTS,
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
} from '../config';

interface IncidentType {
  key: string;
  label: string;
  emoji: string;
  color: string;
}

interface IncidentReport {
  id: string;
  type: string;
  label: string;
  color: string;
  description: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  source: 'gps' | 'manual';
  photo: string | null; // photo as a data URL (sent online only, never by SMS)
  time: number;
  device_id: string; // random ID per phone, used only to limit spam
  share_contact: boolean;
  reporter_name: string;
  reporter_phone: string;
  reporter_barangay: string;
}

// resident profile, kept on this phone
interface Profile {
  name: string;
  phone: string;
  barangay: string;
  share: boolean;
}

// a verified report as the public map receives it
interface PublicReport {
  id: string;
  type: string;
  description: string | null;
  lat: number;
  lng: number;
  status: string;
  created_at: string;
}

// a notice posted by the admin
interface Announcement {
  id: string;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'urgent';
  created_at: string;
}

const DEVICE_KEY = 'angat_device_id';
const REPORTS_CACHE_KEY = 'angat_reports_cache';
const ANN_CACHE_KEY = 'angat_announcements';
const ANN_SEEN_KEY = 'angat_ann_seen';
const REFRESH_MS = 2 * 60 * 1000; // reload verified reports and notices every 2 minutes
const PHONE_RE = /^[+0-9][0-9 +()\-]{6,19}$/;

// same box the server accepts and the offline map covers
const ANGAT_BOX = { south: 14.85, north: 15.05, west: 120.95, east: 121.15 };

@Component({
  selector: 'app-home',
  templateUrl: './home.page.html',
  styleUrls: ['./home.page.scss'],
  standalone: true,
  imports: [
    IonContent,
    IonButton,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonMenu,
    IonModal,
    IonTextarea,
    IonInput,
    IonSelect,
    IonSelectOption,
    IonToggle,
    DatePipe,
    ResponderPanelComponent,
  ],
})
export class HomePage implements AfterViewInit, OnDestroy {
  @ViewChild('mapEl') mapEl?: ElementRef<HTMLDivElement>;
  private initTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private map!: L.Map;
  private serverLayer = L.layerGroup(); // pins for verified reports

  // weather
  weather = signal<WeatherData | null>(null);
  weatherLoading = signal(true);
  expanded = signal(false);

  // announcements
  announcements = signal<Announcement[]>(this.loadAnnCache());
  seenAnn = signal<string[]>(this.loadSeen());
  annOpen = signal(false);
  unread = computed(() => this.announcements().filter(a => !this.seenAnn().includes(a.id)));
  // the newest unread notice, urgent ones first
  banner = computed(() => {
    const u = this.unread();
    return u.find(a => a.severity === 'urgent') ?? u[0] ?? null;
  });
  // form for admins
  aTitle = signal('');
  aBody = signal('');
  aSeverity = signal<'info' | 'warning' | 'urgent'>('info');
  aHours = signal('24');
  aError = signal('');
  aSaving = signal(false);

  // emergency numbers sheet
  callsOpen = signal(false);
  readonly contacts = EMERGENCY_CONTACTS;

  // responder login and review panel
  panelOpen = signal(false);
  private push = inject(PushService);

  // about sheet
  aboutOpen = signal(false);

  // resident profile (kept on this phone)
  readonly barangays = BARANGAYS;
  profile = signal<Profile>(this.loadProfile());
  profileOpen = signal(false);
  pName = signal('');
  pPhone = signal('');
  pBarangay = signal('');
  pShare = signal(false);
  pError = signal('');

  // staff profile (responders and admins); the department is set by the admin
  staffProfileOpen = signal(false);
  sName = signal('');
  sPosition = signal('');
  sPhone = signal('');
  sError = signal('');
  sSaving = signal(false);

  // report form
  readonly types: IncidentType[] = [
    { key: 'fire',      label: 'Fire',      emoji: '🔥', color: '#e53935' },
    { key: 'accident',  label: 'Accident',  emoji: '🚗', color: '#fb8c00' },
    { key: 'flood',     label: 'Flood',     emoji: '🌊', color: '#1e88e5' },
    { key: 'landslide', label: 'Landslide', emoji: '⛰️', color: '#795548' },
    { key: 'medical',   label: 'Medical',   emoji: '🚑', color: '#8e24aa' },
    { key: 'crime',     label: 'Crime',     emoji: '🚨', color: '#455a64' },
    { key: 'other',     label: 'Other',     emoji: '⚠️', color: '#6d4c41' },
  ];

  reportOpen = signal(false);
  selectedType = signal('');
  description = signal('');
  photo = signal<string | null>(null);
  location = signal<{
    lat: number;
    lng: number;
    accuracy: number | null;
    source: 'gps' | 'manual';
  } | null>(null);
  locating = signal(false);
  locationError = signal('');
  sending = signal(false);
  sent = signal(false);
  resultMsg = signal('');
  resultOk = signal(false);
  // the report being sent; kept after a failure so that trying again reuses its id
  private attempt: { content: string; id: string; time: number } | null = null;

  // choosing the location on the map
  picking = signal(false);
  private pickMarker?: L.Marker;
  private pickHandler = (e: L.LeafletMouseEvent) => this.pickMarker?.setLatLng(e.latlng);

  canSend = computed(
    () => !!this.selectedType() && !!this.location() && !this.sending() && !this.sent(),
  );

  // approximate center of Angat, Bulacan; adjust later
  private center: L.LatLngExpression = [14.9272, 121.0300];

  // default zoom on the town (higher number = closer in; try 14 to 16)
  private readonly DEFAULT_ZOOM = 15;

  constructor(
    private weatherService: WeatherService,
    private menu: MenuController,
    public auth: AuthService,
    private sb: SupabaseService,
  ) {
    // a tapped staff alert opens the review panel, which then shows that report
    effect(() => {
      if (this.push.tapped()) this.panelOpen.set(true);
    });

    // coming from the start screen after a staff login: open the review panel
    const st = history.state as { openPanel?: boolean } | null;
    if (st?.openPanel) setTimeout(() => this.panelOpen.set(true), 600);
  }

  ngAfterViewInit() {
    this.initTimer = setTimeout(() => this.initMap(), 300);
    this.loadWeather();
    this.loadAnnouncements();
    App.addListener('resume', () => {
      this.loadWeather();
      this.loadServerReports();
      this.loadAnnouncements();
    });
  }

  ngOnDestroy() {
    clearTimeout(this.initTimer);
    clearInterval(this.pollTimer);
    this.map?.remove();
  }

  // ---------- weather ----------
  private async loadWeather() {
    try {
      this.weather.set(await this.weatherService.get());
    } catch (e) {
      console.error('weather error', e);
    }
    this.weatherLoading.set(false);
  }

  toggleWeather() {
    this.expanded.update(v => !v);
  }

  // ---------- menu ----------
  openMenu() {
    this.menu.open('main-menu');
  }

  async menuAction(action: string) {
    await this.menu.close('main-menu');
    if (action === 'report') this.openReport();
    else if (action === 'hotlines') this.openCalls();
    else if (action === 'announcements') this.openAnnouncements();
    else if (action === 'login') this.openPanel();
    else if (action === 'profile') this.openProfile();
    else if (action === 'staffprofile') this.openStaffProfile();
    else if (action === 'logout') await this.auth.signOut();
    else if (action === 'about') this.aboutOpen.set(true);
    // 'home' only closes the menu, because the map is already the home screen
  }

  closeAbout() {
    this.aboutOpen.set(false);
  }

  // ---------- announcements ----------
  private loadAnnCache(): Announcement[] {
    try {
      return JSON.parse(localStorage.getItem(ANN_CACHE_KEY) || '[]');
    } catch {
      return [];
    }
  }

  private loadSeen(): string[] {
    try {
      return JSON.parse(localStorage.getItem(ANN_SEEN_KEY) || '[]');
    } catch {
      return [];
    }
  }

  // the database only returns notices that are on and not expired
  private async loadAnnouncements() {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;
    try {
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/announcements` +
          `?select=id,title,body,severity,created_at&order=created_at.desc&limit=20`,
        { headers: { apikey: SUPABASE_ANON_KEY } },
      );
      if (!res.ok) {
        console.error('Could not load announcements:', res.status, await res.text());
        return;
      }
      const rows: Announcement[] = await res.json();
      this.announcements.set(rows);
      try {
        localStorage.setItem(ANN_CACHE_KEY, JSON.stringify(rows));
      } catch {}
    } catch {
      // offline: the saved list stays
    }
  }

  openAnnouncements() {
    this.annOpen.set(true);
    this.markSeen();
  }

  closeAnnouncements() {
    this.annOpen.set(false);
  }

  private markSeen() {
    const ids = this.announcements().map(a => a.id);
    this.seenAnn.set(ids);
    try {
      localStorage.setItem(ANN_SEEN_KEY, JSON.stringify(ids.slice(0, 100)));
    } catch {}
  }

  // admins only; the database refuses anyone else
  async postAnnouncement() {
    const title = this.aTitle().trim();
    const body = this.aBody().trim();
    if (!title || !body) {
      this.aError.set('Enter a title and a message.');
      return;
    }
    this.aSaving.set(true);
    this.aError.set('');
    const hours = Number(this.aHours());
    const expires_at = hours > 0 ? new Date(Date.now() + hours * 3600_000).toISOString() : null;
    const { error } = await this.sb.client
      .from('announcements')
      .insert({ title, body, severity: this.aSeverity(), expires_at });
    this.aSaving.set(false);
    if (error) {
      this.aError.set('Could not post: ' + error.message);
      return;
    }
    this.aTitle.set('');
    this.aBody.set('');
    this.aSeverity.set('info');
    this.aHours.set('24');
    await this.loadAnnouncements();
    this.markSeen();
  }

  async removeAnnouncement(id: string) {
    const { error } = await this.sb.client
      .from('announcements')
      .update({ active: false })
      .eq('id', id);
    if (error) {
      this.aError.set('Could not remove it: ' + error.message);
      return;
    }
    await this.loadAnnouncements();
  }

  // ---------- responder panel ----------
  openPanel() {
    this.panelOpen.set(true);
  }

  closePanel() {
    this.panelOpen.set(false);
  }

  // "Show on map" from the responder panel
  locateReport(p: { lat: number; lng: number }) {
    this.panelOpen.set(false);
    this.map?.setView([p.lat, p.lng], 17);
    setTimeout(() => this.map?.invalidateSize(), 100);
  }

  // ---------- resident profile ----------
  private loadProfile(): Profile {
    try {
      const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (p) {
        return {
          name: p.name ?? '',
          phone: p.phone ?? '',
          barangay: p.barangay ?? '',
          share: !!p.share,
        };
      }
    } catch {}
    return { name: '', phone: '', barangay: '', share: false };
  }

  openProfile() {
    const p = this.profile();
    this.pName.set(p.name);
    this.pPhone.set(p.phone);
    this.pBarangay.set(p.barangay);
    this.pShare.set(p.share);
    this.pError.set('');
    this.profileOpen.set(true);
  }

  closeProfile() {
    this.profileOpen.set(false);
  }

  saveProfile() {
    const name = this.pName().trim();
    const phone = this.pPhone().trim();
    if (phone && !PHONE_RE.test(phone)) {
      this.pError.set('Enter a valid phone number, for example 0917 123 4567.');
      return;
    }
    if (this.pShare() && !name && !phone) {
      this.pError.set('Add your name or phone number, or turn sharing off.');
      return;
    }
    const p: Profile = { name, phone, barangay: this.pBarangay(), share: this.pShare() };
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
    } catch {}
    this.profile.set(p);
    this.profileOpen.set(false);
  }

  clearProfile() {
    try {
      localStorage.removeItem(PROFILE_KEY);
    } catch {}
    this.profile.set({ name: '', phone: '', barangay: '', share: false });
    this.profileOpen.set(false);
  }

  // ---------- staff profile ----------
  openStaffProfile() {
    const p = this.auth.profile();
    this.sName.set(p?.display_name ?? '');
    this.sPosition.set(p?.position ?? '');
    this.sPhone.set(p?.phone ?? '');
    this.sError.set('');
    this.staffProfileOpen.set(true);
  }

  closeStaffProfile() {
    this.staffProfileOpen.set(false);
  }

  async saveStaffProfile() {
    const name = this.sName().trim();
    const phone = this.sPhone().trim();
    if (!name) {
      this.sError.set('Enter your name.');
      return;
    }
    if (phone && !PHONE_RE.test(phone)) {
      this.sError.set('Enter a valid phone number, for example 0917 123 4567.');
      return;
    }
    this.sSaving.set(true);
    const err = await this.auth.saveProfile({
      display_name: name,
      agency: this.auth.profile()?.agency ?? '',
      position: this.sPosition().trim(),
      phone,
    });
    this.sSaving.set(false);
    if (err) {
      this.sError.set(err);
      return;
    }
    this.staffProfileOpen.set(false);
  }

  // ---------- emergency numbers ----------
  openCalls() {
    this.callsOpen.set(true);
  }

  closeCalls() {
    this.callsOpen.set(false);
  }

  // opens the phone's dialer with the number filled in
  dial(number: string) {
    if (!number) return;
    window.location.href = `tel:${number.replace(/\s+/g, '')}`;
  }

  // ---------- report form ----------
  openReport() {
    if (this.sending()) {
      // still sending: show that report instead of an empty form
      this.reportOpen.set(true);
      return;
    }
    this.attempt = null;
    this.selectedType.set('');
    this.description.set('');
    this.photo.set(null);
    this.location.set(null);
    this.sent.set(false);
    this.sending.set(false);
    this.resultMsg.set('');
    this.reportOpen.set(true);
    this.getLocation();
  }

  closeReport() {
    this.reportOpen.set(false);
  }

  async getLocation() {
    this.locating.set(true);
    this.locationError.set('');
    try {
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 15000,
      });
      this.location.set({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Math.round(pos.coords.accuracy),
        source: 'gps',
      });
    } catch {
      this.locationError.set('Could not get GPS. Use "Set on map" instead.');
    }
    this.locating.set(false);
  }

  // ---------- camera ----------
  async takePhoto() {
    try {
      const img = await Camera.getPhoto({
        quality: 60,
        width: 1024,
        allowEditing: false,
        resultType: CameraResultType.DataUrl,
        source: CameraSource.Camera,
      });
      this.photo.set(img.dataUrl ?? null);
    } catch {
      // the person closed the camera without taking a photo
    }
  }

  removePhoto() {
    this.photo.set(null);
  }

  // ---------- manual location ----------
  startPick() {
    this.reportOpen.set(false);
    this.picking.set(true);

    const loc = this.location();
    const start: L.LatLngExpression = loc ? [loc.lat, loc.lng] : this.map.getCenter();

    this.pickMarker = L.marker(start, { icon: this.pinIcon('#e53935'), draggable: true }).addTo(
      this.map,
    );
    this.map.setView(start, 16);
    this.map.on('click', this.pickHandler);
    setTimeout(() => this.map.invalidateSize(), 50);
  }

  private endPick() {
    this.map.off('click', this.pickHandler);
    this.pickMarker?.remove();
    this.pickMarker = undefined;
    this.picking.set(false);
    setTimeout(() => this.map.invalidateSize(), 50);
  }

  confirmPick() {
    const ll = this.pickMarker?.getLatLng();
    if (ll) {
      this.location.set({ lat: ll.lat, lng: ll.lng, accuracy: null, source: 'manual' });
      this.locationError.set('');
    }
    this.endPick();
    this.reportOpen.set(true);
  }

  cancelPick() {
    this.endPick();
    this.reportOpen.set(true);
  }

  // ---------- sending ----------
  // random ID made once per phone, used only to limit spam (not linked to any person)
  private deviceId(): string {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = crypto.randomUUID();
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch {
      return '';
    }
  }

  async submit() {
    if (!this.canSend()) return;
    const t = this.types.find(x => x.key === this.selectedType())!;
    const loc = this.location()!;

    // the server only accepts reports from inside Angat
    if (
      loc.lat < ANGAT_BOX.south || loc.lat > ANGAT_BOX.north ||
      loc.lng < ANGAT_BOX.west || loc.lng > ANGAT_BOX.east
    ) {
      this.resultOk.set(false);
      this.resultMsg.set(OUTSIDE_MSG);
      return;
    }

    // contact details travel with the report only when the resident turned sharing on
    const prof = this.profile();
    const share = prof.share && !!(prof.name || prof.phone);

    // Trying the same report again keeps its id, so the server saves it only once.
    // A changed report gets a new id, or the server would drop the changes. The photo does
    // not count: the server adds it to the saved report if it is still missing there.
    const description = this.description().trim();
    const content = JSON.stringify([t.key, description, loc.lat, loc.lng]);
    if (this.attempt?.content !== content) {
      this.attempt = { content, id: Date.now().toString(36), time: Date.now() };
    }

    const report: IncidentReport = {
      id: this.attempt.id,
      type: t.key,
      label: t.label,
      color: t.color,
      description,
      lat: loc.lat,
      lng: loc.lng,
      accuracy: loc.accuracy,
      source: loc.source,
      photo: this.photo(),
      time: this.attempt.time,
      device_id: this.deviceId(),
      share_contact: share,
      reporter_name: share ? prof.name : '',
      reporter_phone: share ? prof.phone : '',
      reporter_barangay: share ? prof.barangay : '',
    };

    this.sending.set(true);
    this.resultMsg.set('');
    await this.sendReport(report);
    this.sending.set(false);

    if (this.sent()) this.map?.setView([report.lat, report.lng], 16);
  }

  private finish(ok: boolean, msg: string) {
    this.resultOk.set(ok);
    this.sent.set(ok);
    this.resultMsg.set(msg);
  }

  // online first, then Facebook, then SMS
  private async sendReport(r: IncidentReport) {
    let result: Delivery = { kind: 'no-answer', timedOut: false };
    if (navigator.onLine && REPORT_API_URL) result = await deliver(REPORT_API_URL, r);

    // a refused report stays on screen, so the resident can correct it
    if (result.kind === 'sent' || result.kind === 'refused') {
      this.finish(result.kind === 'sent', resultMessage(result, 'none', !!r.photo));
      return;
    }

    if (
      navigator.onLine &&
      FACEBOOK_RELAY_URL &&
      (await this.postJson(FACEBOOK_RELAY_URL, { text: this.reportText(r), report: r }))
    ) {
      this.finish(true, 'Report sent through Facebook.');
      return;
    }

    // test mode skips the SMS app
    const fallback = TEST_MODE ? 'test' : this.openSms(r) ? 'sms' : 'none';
    this.finish(fallback === 'sms', resultMessage(result, fallback, !!r.photo));
  }

  private async postJson(url: string, body: unknown, ms = 15000): Promise<boolean> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) console.error('Relay request failed:', res.status, await res.text());
      return res.ok;
    } catch (e) {
      console.error('Relay request error:', e);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private reportText(r: IncidentReport): string {
    const how = r.source === 'manual' ? '(set by reporter on map)' : `(GPS ±${r.accuracy ?? '?'} m)`;
    const lines = [
      `ANGAT WATCH: ${r.label.toUpperCase()}`,
      `Location: ${r.lat.toFixed(5)}, ${r.lng.toFixed(5)} ${how}`,
      `Map: https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lng}#map=18/${r.lat}/${r.lng}`,
    ];
    if (r.description) lines.push(`Details: ${r.description}`);
    if (r.share_contact) {
      const who = [r.reporter_name, r.reporter_phone, r.reporter_barangay]
        .filter(Boolean)
        .join(', ');
      if (who) lines.push(`From: ${who}`);
    }
    lines.push(new Date(r.time).toLocaleString('en-PH'));
    return lines.join('\n');
  }

  // opens the phone's SMS app with the report filled in
  private openSms(r: IncidentReport): boolean {
    if (!REPORT_SMS_NUMBER) return false;
    window.location.href = `sms:${REPORT_SMS_NUMBER}?body=${encodeURIComponent(this.reportText(r))}`;
    return true;
  }

  // ---------- verified reports from the server ----------
  private async loadServerReports() {
    if (!this.map || !SUPABASE_URL || !SUPABASE_ANON_KEY) return;
    try {
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/public_reports` +
          `?select=id,type,description,lat,lng,status,created_at` +
          `&order=created_at.desc&limit=200`,
        { headers: { apikey: SUPABASE_ANON_KEY } },
      );
      if (!res.ok) {
        console.error('Could not load reports:', res.status, await res.text());
        return;
      }
      const rows: PublicReport[] = await res.json();
      this.drawServerPins(rows);
      try {
        localStorage.setItem(REPORTS_CACHE_KEY, JSON.stringify(rows));
      } catch {}
    } catch (e) {
      // offline: the pins from the last successful load stay on the map
      console.warn('Reports not refreshed (offline?)', e);
    }
  }

  private drawServerPins(rows: PublicReport[]) {
    this.serverLayer.clearLayers();
    rows.forEach(r => this.addServerPin(r));
  }

  private addServerPin(r: PublicReport) {
    const t = this.types.find(x => x.key === r.type);
    const label = t ? `${t.emoji} ${t.label}` : r.type;
    const status = r.status === 'responding' ? 'Responding' : 'Verified';
    const desc = r.description
      ? `<div style="margin-top:4px">${this.esc(r.description)}</div>`
      : '';

    L.marker([r.lat, r.lng], { icon: this.pinIcon(t?.color ?? '#6d4c41') })
      .addTo(this.serverLayer)
      .bindPopup(
        `<strong>${this.esc(label)}</strong><br>` +
          `<small>${this.ago(r.created_at)} · ${status}</small>${desc}`,
      );
  }

  // report text comes from the public, so it is escaped before going into HTML
  private esc(s: string): string {
    return s.replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
    );
  }

  private ago(iso: string): string {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    return `${Math.round(h / 24)} d ago`;
  }

  // ---------- map ----------
  // pin-drop marker drawn as an inline SVG, tinted per incident type
  private pinIcon(color: string): L.DivIcon {
    return L.divIcon({
      className: 'pin-icon',
      html: `
        <svg width="30" height="42" viewBox="0 0 30 42" xmlns="http://www.w3.org/2000/svg">
          <path d="M15 0C6.7 0 0 6.7 0 15c0 11.2 15 27 15 27s15-15.8 15-27C30 6.7 23.3 0 15 0z"
                fill="${color}" stroke="#ffffff" stroke-width="2"/>
          <circle cx="15" cy="15" r="6" fill="#ffffff"/>
        </svg>`,
      iconSize: [30, 42],
      iconAnchor: [15, 42],
      popupAnchor: [0, -38],
    });
  }

  private initMap() {
    const el = this.mapEl?.nativeElement;
    if (!el || this.map) return; // page not ready, or the map already exists

    // fallback limits (the box used in the pmtiles extract);
    // replaced by the real boundary once angat-boundary.geojson loads
    const angatBounds = L.latLngBounds([14.85, 120.95], [15.05, 121.15]);

    this.map = L.map(el, {
      zoomControl: false, // the weather card sits there; phones use pinch to zoom
      maxBounds: angatBounds,
      maxBoundsViscosity: 1.0,
      minZoom: 11,
      maxZoom: 17,
      preferCanvas: true,
    }).setView(this.center, this.DEFAULT_ZOOM);

    // offline base map (loaded into memory so it also works inside the Android app)
    this.mountBaseMap();

    // hard border around Angat
    this.addBorder();

    // verified reports: show the saved copy first, then refresh from the server
    this.serverLayer.addTo(this.map);
    try {
      const cached = JSON.parse(localStorage.getItem(REPORTS_CACHE_KEY) || '[]');
      this.drawServerPins(cached);
    } catch {}
    this.loadServerReports();
    this.pollTimer = setInterval(() => {
      this.loadServerReports();
      this.loadAnnouncements();
    }, REFRESH_MS);

    this.map.invalidateSize();

    // coming from the start screen via "Show on map"
    const go = (history.state as { locate?: { lat: number; lng: number } } | null)?.locate;
    if (go) this.map.setView([go.lat, go.lng], 17);
  }

  // the offline base map; the file is loaded into memory so it also works inside the Android app
  private async mountBaseMap() {
    try {
      await servePmtilesFromMemory('assets/angat.pmtiles');
    } catch (e) {
      console.error('Could not load the map file:', e);
    }
    const baseMap = leafletLayer({
      url: 'assets/angat.pmtiles',
      flavor: 'light',
      lang: 'en',
      maxDataZoom: 14, // use 15 if your map file was extracted with --maxzoom=15
    }) as unknown as L.Layer;

    baseMap.addTo(this.map);
  }

  // draws Angat's boundary, greys out everything outside it, and locks the map to it
  private async addBorder() {
    try {
      const res = await fetch('assets/angat-boundary.geojson');
      if (!res.ok) throw new Error('boundary file not found');
      const data = await res.json();

      const features: any[] = data.type === 'FeatureCollection' ? data.features : [data];

      // collect the outline ring of every polygon part
      const rawRings: number[][][] = [];
      for (const f of features) {
        const g = f.geometry;
        if (g?.type === 'Polygon') {
          rawRings.push(g.coordinates[0]);
        } else if (g?.type === 'MultiPolygon') {
          g.coordinates.forEach((p: number[][][]) => rawRings.push(p[0]));
        }
      }
      if (!rawRings.length) throw new Error('no polygon in boundary file');

      // thin out the points (tolerance in degrees, about 25 m)
      const TOLERANCE = 0.00025;
      const rings: L.LatLng[][] = rawRings.map(ring => {
        const pts = ring.map(c => L.point(c[0], c[1]));
        return L.LineUtil.simplify(pts, TOLERANCE).map(p => L.latLng(p.y, p.x));
      });

      const bounds = L.latLngBounds(rings.flat());

      // SVG layer drawn once, far beyond the screen edges,
      // so dragging the map never reveals an undrawn area
      const svg = L.svg({ padding: 3 });

      // 1) the red border line
      L.polygon(rings, {
        renderer: svg,
        noClip: true,
        fill: false,
        color: '#c62828',
        weight: 4,
        interactive: false,
      }).addTo(this.map);

      // 2) grey mask over everything outside the border
      const big = bounds.pad(2);
      const outer = [
        big.getSouthWest(),
        big.getNorthWest(),
        big.getNorthEast(),
        big.getSouthEast(),
      ];
      L.polygon([outer, ...rings], {
        renderer: svg,
        noClip: true,
        stroke: false,
        fillColor: '#37474f',
        fillOpacity: 0.55,
        interactive: false,
      }).addTo(this.map);

      // 3) hard lock: no panning or zooming out beyond Angat
      const lock = bounds.pad(0.03);
      this.map.setMaxBounds(lock);
      this.map.setMinZoom(this.map.getBoundsZoom(lock));
    } catch (e) {
      console.warn('Angat border not loaded, using the box limits instead:', e);
    }
  }

  onReport() { this.openReport(); }
  onCall()   { this.openCalls(); }
}