import { Injectable, computed, signal } from '@angular/core';
import { SupabaseService } from './supabase.service';

export type StaffRole = 'responder' | 'admin';

export interface StaffProfile {
  display_name: string;
  agency: string;
  position: string;
  phone: string;
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  ready = signal(false); // true once the saved login has been checked
  userId = signal<string | null>(null);
  email = signal('');
  role = signal<StaffRole | null>(null);
  profile = signal<StaffProfile | null>(null);

  isStaff = computed(() => this.role() !== null);
  // only the overall admin (no department) sees every report; everyone else sees their
  // own department's. While the profile is not loaded, nobody counts as overall admin.
  canSeeAll = computed(() => {
    const p = this.profile();
    return this.role() === 'admin' && p !== null && !p.agency;
  });
  // short text for the banner tag
  label = computed(() =>
    this.role() === 'admin'
      ? `${this.profile()?.agency ?? ''} Admin`.trim()
      : this.profile()?.agency || 'Staff',
  );

  private resolveReady!: () => void;
  private readyPromise = new Promise<void>(r => (this.resolveReady = r));

  constructor(private sb: SupabaseService) {
    this.sb.client.auth.onAuthStateChange((_event, session) => {
      // Supabase should not be called directly inside this callback
      setTimeout(() => this.apply(session?.user.id ?? null, session?.user.email ?? ''), 0);
    });
    this.sb.client.auth
      .getSession()
      .then(({ data }) =>
        this.apply(data.session?.user.id ?? null, data.session?.user.email ?? ''),
      );
  }

  whenReady() {
    return this.readyPromise;
  }

  // reads the account's role and profile from the profiles table
  async apply(uid: string | null, email = '') {
    if (!uid) {
      this.userId.set(null);
      this.email.set('');
      this.role.set(null);
      this.profile.set(null);
    } else {
      // the role is read on its own, so a missing profile column can never lock staff out
      const { data } = await this.sb.client
        .from('profiles')
        .select('role')
        .eq('id', uid)
        .maybeSingle();
      const r = data?.role;
      this.userId.set(uid);
      if (email) this.email.set(email);
      this.role.set(r === 'responder' || r === 'admin' ? (r as StaffRole) : null);

      if (this.role()) {
        const { data: p } = await this.sb.client
          .from('profiles')
          .select('display_name, agency, position, phone')
          .eq('id', uid)
          .maybeSingle();
        this.profile.set(
          p
            ? {
                display_name: p.display_name ?? '',
                agency: p.agency ?? '',
                position: p.position ?? '',
                phone: p.phone ?? '',
              }
            : null,
        );
      } else {
        this.profile.set(null);
      }
    }
    this.ready.set(true);
    this.resolveReady();
  }

  // saves the person's own profile; the department is set by the admin, so it is not sent
  async saveProfile(p: StaffProfile): Promise<string | null> {
    const uid = this.userId();
    if (!uid) return 'You are not logged in.';
    const { data, error } = await this.sb.client
      .from('profiles')
      .update({
        display_name: p.display_name || null,
        position: p.position || null,
        phone: p.phone || null,
      })
      .eq('id', uid)
      .select('id');
    if (error || !data || data.length === 0) return 'Could not save your profile.';
    this.profile.set({ ...p, agency: this.profile()?.agency ?? '' });
    return null;
  }

  async signOut() {
    await this.sb.client.auth.signOut();
    await this.apply(null);
  }
}