import {
  Component,
  AfterViewInit,
  OnDestroy,
  ElementRef,
  ViewChild,
  signal,
  computed,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  IonContent,
  IonButton,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonMenuButton,
  IonMenu,
  IonList,
  IonItem,
  IonLabel,
  IonModal,
  IonTextarea,
  MenuController,
} from '@ionic/angular';
import { App } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import * as L from 'leaflet';
import { leafletLayer } from 'protomaps-leaflet';
import { WeatherService, WeatherData } from '../services/weather.service';
import {
  REPORT_API_URL,
  FACEBOOK_RELAY_URL,
  REPORT_SMS_NUMBER,
  TEST_MODE,
  EMERGENCY_CONTACTS,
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
}

type SendResult = 'online' | 'facebook' | 'sms' | 'test' | 'failed';

const MY_REPORTS_KEY = 'angat_my_reports';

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
    IonMenuButton,
    IonMenu,
    IonList,
    IonItem,
    IonLabel,
    IonModal,
    IonTextarea,
    DatePipe,
  ],
})
export class HomePage implements AfterViewInit, OnDestroy {
  @ViewChild('mapEl') mapEl?: ElementRef<HTMLDivElement>;
  private initTimer?: ReturnType<typeof setTimeout>;
  private map!: L.Map;

  // weather
  weather = signal<WeatherData | null>(null);
  weatherLoading = signal(true);
  expanded = signal(false);

  // emergency numbers sheet
  callsOpen = signal(false);
  readonly contacts = EMERGENCY_CONTACTS;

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
  ) {}

  ngAfterViewInit() {
    this.initTimer = setTimeout(() => this.initMap(), 300);
    this.loadWeather();
    App.addListener('resume', () => this.loadWeather());
  }

  ngOnDestroy() {
    clearTimeout(this.initTimer);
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
  async menuAction(action: string) {
    await this.menu.close('main-menu');
    if (action === 'report') this.openReport();
    else if (action === 'hotlines') this.openCalls();
    else console.log('menu:', action);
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
  async submit() {
    if (!this.canSend()) return;
    const t = this.types.find(x => x.key === this.selectedType())!;
    const loc = this.location()!;

    const report: IncidentReport = {
      id: Date.now().toString(36),
      type: t.key,
      label: t.label,
      color: t.color,
      description: this.description().trim(),
      lat: loc.lat,
      lng: loc.lng,
      accuracy: loc.accuracy,
      source: loc.source,
      photo: this.photo(),
      time: Date.now(),
    };

    this.sending.set(true);
    const via = await this.sendReport(report);
    this.sending.set(false);

    if (via === 'failed') {
      this.resultOk.set(false);
      this.resultMsg.set('Could not send. Set the SMS number in config.ts, or try again.');
      return;
    }

    this.resultOk.set(true);
    this.sent.set(true);

    let msg =
      via === 'online'
        ? 'Report sent.'
        : via === 'facebook'
          ? 'Report sent through Facebook.'
          : via === 'test'
            ? 'Test mode: nothing was sent. The pin was added to the map.'
            : 'No connection to the server. Your SMS app opened with the report ready. Press Send to finish.';
    if (via === 'sms' && report.photo) msg += ' Photos cannot be sent by SMS.';
    this.resultMsg.set(msg);

    this.saveLocal(report);
    this.addReportPin(report);
    this.map?.setView([report.lat, report.lng], 16);
  }

  // online first, then Facebook, then SMS
  private async sendReport(r: IncidentReport): Promise<SendResult> {
    if (navigator.onLine) {
      if (REPORT_API_URL && (await this.postJson(REPORT_API_URL, r))) return 'online';
      if (
        FACEBOOK_RELAY_URL &&
        (await this.postJson(FACEBOOK_RELAY_URL, { text: this.reportText(r), report: r }))
      ) {
        return 'facebook';
      }
    }
    if (TEST_MODE) return 'test'; // skip the SMS app while testing
    return this.openSms(r) ? 'sms' : 'failed';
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
      return res.ok;
    } catch {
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
    lines.push(new Date(r.time).toLocaleString('en-PH'));
    return lines.join('\n');
  }

  // opens the phone's SMS app with the report filled in
  private openSms(r: IncidentReport): boolean {
    if (!REPORT_SMS_NUMBER) return false;
    window.location.href = `sms:${REPORT_SMS_NUMBER}?body=${encodeURIComponent(this.reportText(r))}`;
    return true;
  }

  // ---------- my reports (saved on this phone, without photos) ----------
  private loadLocal(): IncidentReport[] {
    try {
      return JSON.parse(localStorage.getItem(MY_REPORTS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  private saveLocal(r: IncidentReport) {
    try {
      const list = this.loadLocal();
      list.push({ ...r, photo: null });
      localStorage.setItem(MY_REPORTS_KEY, JSON.stringify(list.slice(-50)));
    } catch {}
  }

  private addReportPin(r: IncidentReport) {
    if (!this.map) return;
    L.marker([r.lat, r.lng], { icon: this.pinIcon(r.color) })
      .addTo(this.map)
      .bindPopup(`${r.label}<br>${new Date(r.time).toLocaleString('en-PH')}`);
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

    const baseMap = leafletLayer({
      url: 'assets/angat.pmtiles',
      flavor: 'light',
      lang: 'en',
      maxDataZoom: 14,
    }) as unknown as L.Layer;

    baseMap.addTo(this.map);

    // hard border around Angat
    this.addBorder();

    // reports this phone has sent
    this.loadLocal().forEach(r => this.addReportPin(r));

    this.map.invalidateSize();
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