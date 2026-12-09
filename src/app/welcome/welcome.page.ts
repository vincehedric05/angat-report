import { Component, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonInput,
  IonModal,
  IonSelect,
  IonSelectOption,
  IonToggle,
} from '@ionic/angular';
import { BARANGAYS } from '../barangays';
import { ONBOARDED_KEY, PROFILE_KEY } from '../storage-keys';
import { ResponderPanelComponent } from '../responder/responder-panel.component';

const PHONE_RE = /^[+0-9][0-9 +()\-]{6,19}$/;

@Component({
  selector: 'app-welcome',
  standalone: true,
  imports: [
    IonButton,
    IonContent,
    IonInput,
    IonModal,
    IonSelect,
    IonSelectOption,
    IonToggle,
    ResponderPanelComponent,
  ],
  template: `
    <ion-content [fullscreen]="true" class="welcome">
      <div class="wrap">
        <div class="brand">
          <div class="logo">🛡️</div>
          <h1>Angat Watch</h1>
          <p>Report emergencies and get help in Angat, Bulacan</p>
        </div>

        <div class="card">
          <h2>About you <span>(optional)</span></h2>
          <p class="note">
            Add your details so responders can reach you. You can skip this and report
            anonymously. Your details stay on this phone, and they are sent only with a report,
            only when sharing is on, and only responders and operators can see them.
          </p>

          <ion-input
            label="Name"
            labelPlacement="floating"
            fill="outline"
            (ionInput)="name.set($any($event).detail.value ?? '')"
          ></ion-input>

          <ion-input
            class="gap"
            label="Phone number"
            labelPlacement="floating"
            fill="outline"
            type="tel"
            (ionInput)="phone.set($any($event).detail.value ?? '')"
          ></ion-input>

          <ion-select
            class="gap"
            label="Barangay"
            labelPlacement="floating"
            fill="outline"
            interface="action-sheet"
            (ionChange)="barangay.set($any($event).detail.value ?? '')"
          >
            @for (b of barangays; track b) {
              <ion-select-option [value]="b">{{ b }}</ion-select-option>
            }
          </ion-select>

          <ion-toggle
            class="gap"
            (ionChange)="share.set($any($event).detail.checked)"
          >
            Include these with my reports
          </ion-toggle>

          @if (error()) {
            <div class="err">{{ error() }}</div>
          }

          <ion-button class="gap" expand="block" (click)="save()">Save and continue</ion-button>
          <ion-button expand="block" fill="clear" (click)="skip()">Skip for now</ion-button>
        </div>

        <div class="staff">
          <span>Dispatcher or responder?</span>
          <ion-button size="small" fill="outline" color="light" (click)="loginOpen.set(true)">
            Log in
          </ion-button>
        </div>
      </div>

      <!-- dispatcher / responder login -->
      <ion-modal [isOpen]="loginOpen()" (didDismiss)="loginOpen.set(false)">
        <ng-template>
          <app-responder-panel
            (closed)="loginOpen.set(false)"
            (loggedIn)="onLoggedIn()"
            (locate)="onLocate($event)"
          ></app-responder-panel>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
  styles: [
    `
      ion-content.welcome {
        --background: linear-gradient(180deg, #14213d 0%, #1f3a68 100%);
      }
      .wrap {
        min-height: 100%;
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 18px;
        padding: 24px 18px calc(24px + env(safe-area-inset-bottom, 0px));
      }
      .brand { text-align: center; color: #ffffff; }
      .logo { font-size: 56px; line-height: 1; }
      h1 { margin: 8px 0 4px; font-size: 30px; font-weight: 800; letter-spacing: 0.3px; }
      .brand p { margin: 0; color: #c9d4ea; font-size: 14px; }
      .card {
        background: #ffffff;
        color: #202124;
        border-radius: 18px;
        padding: 16px;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
      }
      .card h2 { margin: 0 0 4px; font-size: 18px; }
      .card h2 span { font-weight: 400; color: #5f6368; font-size: 14px; }
      .note { margin: 0 0 12px; font-size: 13px; color: #5f6368; }
      .gap { margin-top: 12px; }
      .err {
        margin-top: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        background: #fdecea;
        color: #b71c1c;
        font-size: 14px;
      }
      .staff {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 12px 14px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
        font-size: 14px;
      }
    `,
  ],
})
export class WelcomePage {
  readonly barangays = BARANGAYS;

  name = signal('');
  phone = signal('');
  barangay = signal('');
  share = signal(false);
  error = signal('');
  loginOpen = signal(false);

  constructor(private router: Router) {}

  // saves the profile (if anything was filled in) and goes to the map
  save() {
    const name = this.name().trim();
    const phone = this.phone().trim();

    if (phone && !PHONE_RE.test(phone)) {
      this.error.set('Enter a valid phone number, for example 0917 123 4567.');
      return;
    }
    if (this.share() && !name && !phone) {
      this.error.set('Add your name or phone number, or turn sharing off.');
      return;
    }

    if (name || phone || this.barangay()) {
      try {
        localStorage.setItem(
          PROFILE_KEY,
          JSON.stringify({ name, phone, barangay: this.barangay(), share: this.share() }),
        );
      } catch {}
    }
    this.finish();
  }

  skip() {
    this.finish();
  }

  // a dispatcher or responder just logged in: continue to the map with the panel open
  onLoggedIn() {
    this.loginOpen.set(false);
    this.finish({ openPanel: true });
  }

  // "Show on map" pressed inside the panel
  onLocate(p: { lat: number; lng: number }) {
    this.loginOpen.set(false);
    this.finish({ locate: p });
  }

  private finish(state: Record<string, unknown> = {}) {
    try {
      localStorage.setItem(ONBOARDED_KEY, '1');
    } catch {}
    this.router.navigate(['/home'], { state });
  }
}