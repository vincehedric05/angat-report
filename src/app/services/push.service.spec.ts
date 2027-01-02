import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PUSH_TOKEN_KEY } from '../storage-keys';
import { AuthService } from './auth.service';
import { PUSH_PLUGIN, PushService } from './push.service';
import { SupabaseService } from './supabase.service';

describe('PushService', () => {
  let listeners: Record<string, (v: any) => any>;
  let permission: string;
  let rpcError: { message: string } | null;
  const auth = {
    ready: signal(true),
    userId: signal<string | null>(null),
    isStaff: signal(false),
  };
  const rpc = vi.fn(async () => ({ error: rpcError }));
  const navigate = vi.fn(async () => true);
  const plugin = {
    addListener: (name: string, fn: (v: any) => any) => (listeners[name] = fn),
    checkPermissions: vi.fn(async () => ({ receive: permission })),
    requestPermissions: vi.fn(async () => ({ receive: permission })),
    createChannel: vi.fn(async () => undefined),
    register: vi.fn(async () => undefined),
    unregister: vi.fn(async () => undefined),
  };

  // lets the effect and the work it started finish
  const settle = async () => {
    TestBed.tick();
    await new Promise(r => setTimeout(r));
  };
  const login = (on: boolean) => {
    auth.userId.set(on ? 'u1' : null);
    auth.isStaff.set(on);
  };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    listeners = {};
    permission = 'granted';
    rpcError = null;
    login(false);
    TestBed.configureTestingModule({
      providers: [
        { provide: PUSH_PLUGIN, useValue: plugin },
        { provide: AuthService, useValue: auth },
        { provide: SupabaseService, useValue: { client: { rpc } } },
        { provide: Router, useValue: { navigate } },
      ],
    });
  });

  it('never asks or registers on a phone without a staff login', async () => {
    TestBed.inject(PushService);
    await settle();
    expect(plugin.checkPermissions).not.toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
    expect(plugin.unregister).not.toHaveBeenCalled();
  });

  it('registers after a staff login and forgets the phone after logout', async () => {
    const push = TestBed.inject(PushService);
    login(true);
    await settle();
    expect(plugin.register).toHaveBeenCalledTimes(1);
    await listeners['registration']({ value: 'token-1' });
    expect(rpc).toHaveBeenCalledWith('register_device', { p_token: 'token-1' });
    expect(push.status()).toBe('on');

    login(false);
    await settle();
    expect(plugin.unregister).toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('forget_device', { p_token: 'token-1' });
    expect(localStorage.getItem(PUSH_TOKEN_KEY)).toBeNull();
  });

  it('keeps the id for another try when the logout could not reach the server', async () => {
    localStorage.setItem(PUSH_TOKEN_KEY, 'token-1');
    rpcError = { message: 'offline' };
    TestBed.inject(PushService);
    await settle();
    expect(localStorage.getItem(PUSH_TOKEN_KEY)).toBe('token-1');
  });

  it('says so when notifications are not allowed', async () => {
    permission = 'denied';
    const push = TestBed.inject(PushService);
    login(true);
    await settle();
    expect(push.status()).toBe('denied');
    expect(plugin.register).not.toHaveBeenCalled();
  });

  it('opens the map page with the report of a tapped alert', async () => {
    const push = TestBed.inject(PushService);
    await listeners['pushNotificationActionPerformed']({ notification: { data: { report_id: 'r1' } } });
    expect(navigate).toHaveBeenCalledWith(['/home']);
    expect(push.tapped()).toBe('r1');
  });
});
