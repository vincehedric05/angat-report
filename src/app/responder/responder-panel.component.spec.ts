import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../services/auth.service';
import { PushService } from '../services/push.service';
import { SupabaseService } from '../services/supabase.service';
import { ResponderPanelComponent } from './responder-panel.component';

describe('ResponderPanelComponent alerts', () => {
  const rows = [
    { id: 'r1', type: 'fire', status: 'pending' },
    { id: 'r2', type: 'crime', status: 'verified' },
    { id: 'r3', type: 'crime', status: 'responding' },
  ];
  // answers the few queries the panel makes
  const from = (table: string) => {
    let found: any[] = table === 'reports' ? rows : [];
    const q: any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      in: (col: string, values: string[]) => ((found = found.filter(r => values.includes(r[col]))), q),
      eq: (col: string, v: string) => ((found = found.filter(r => r[col] === v)), q),
      maybeSingle: async () => ({ data: found[0] ?? null }),
      then: (done: (v: any) => void) => done({ data: found, error: null }),
    };
    return q;
  };
  const push = {
    status: signal('on'),
    tapped: signal<string | null>(null),
    received: signal(0),
  };

  const open = async () => {
    const fixture = TestBed.createComponent(ResponderPanelComponent);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 20));
    fixture.detectChanges();
    return fixture;
  };
  const ids = (f: { componentInstance: ResponderPanelComponent }) =>
    f.componentInstance.reports().map(r => r.id);

  beforeEach(() => {
    push.status.set('on');
    push.tapped.set(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: PushService, useValue: push },
        { provide: SupabaseService, useValue: { client: { from } } },
        {
          provide: AuthService,
          useValue: {
            ready: signal(true),
            isStaff: signal(true),
            canSeeAll: signal(true),
            profile: signal(null),
            userId: signal('u1'),
            whenReady: async () => undefined,
          },
        },
      ],
    });
  });

  it('opens on the pending reports', async () => {
    expect(ids(await open())).toEqual(['r1']);
  });

  it('shows the report of a tapped alert first, in its own tab', async () => {
    push.tapped.set('r3');
    const f = await open();
    expect(f.componentInstance.tab()).toBe('active');
    expect(ids(f)).toEqual(['r3', 'r2']);
    expect(push.tapped()).toBeNull();
  });

  it('warns when alerts are off on the phone', async () => {
    push.status.set('denied');
    const f = await open();
    expect(f.nativeElement.textContent).toContain('Alerts are off on this phone');
  });
});
