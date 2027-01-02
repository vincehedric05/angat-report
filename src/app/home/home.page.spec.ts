import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HomePage } from './home.page';
import { PushService } from '../services/push.service';

describe('HomePage', () => {
  let component: HomePage;
  let fixture: ComponentFixture<HomePage>;

  beforeEach(() => {
    fixture = TestBed.createComponent(HomePage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('opens the review panel when a staff alert is tapped', () => {
    TestBed.inject(PushService).tapped.set('r1');
    TestBed.tick();
    expect(component.panelOpen()).toBe(true);
  });
});
