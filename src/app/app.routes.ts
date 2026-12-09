import { Routes } from '@angular/router';
import { ALWAYS_SHOW_START } from './config';
import { ONBOARDED_KEY } from './storage-keys';

// first launch goes to the start screen, later launches go straight to the map
const startPage = () => {
  if (ALWAYS_SHOW_START) return 'welcome';
  try {
    return localStorage.getItem(ONBOARDED_KEY) ? 'home' : 'welcome';
  } catch {
    return 'home';
  }
};

export const routes: Routes = [
  { path: '', redirectTo: startPage, pathMatch: 'full' },
  {
    path: 'welcome',
    loadComponent: () => import('./welcome/welcome.page').then(m => m.WelcomePage),
  },
  {
    path: 'home',
    loadComponent: () => import('./home/home.page').then(m => m.HomePage),
  },
];