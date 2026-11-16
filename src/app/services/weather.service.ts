import { Injectable } from '@angular/core';
import { OPENWEATHER_KEY, ANGAT } from '../config';

export interface HourForecast {
  time: string; // e.g. "3 PM"
  icon: string;
  temp: number;
  rain: number; // chance of rain, %
}

export interface DayForecast {
  label: string;
  icon: string;
  min: number;
  max: number;
  rain: number;
}

export interface WeatherData {
  temp: number;
  feels: number;
  desc: string;
  icon: string;
  humidity: number;
  wind: number;
  precipNow: number;
  hours: HourForecast[];
  days: DayForecast[];
  updated: number;
  fromCache?: boolean;
}

interface Cache {
  current?: { temp: number; feels: number; desc: string; icon: string; humidity: number; wind: number };
  currentAt?: number;
  hours?: HourForecast[];
  days?: DayForecast[];
  forecastAt?: number;
}

const CACHE_KEY = 'angat_weather_v3';
const CURRENT_TTL = 30 * 60 * 1000;      // 30 minutes
const FORECAST_TTL = 3 * 60 * 60 * 1000; // 3 hours

@Injectable({ providedIn: 'root' })
export class WeatherService {
  private emoji(main: string): string {
    switch (main) {
      case 'Clear': return '☀️';
      case 'Clouds': return '☁️';
      case 'Rain': return '🌧️';
      case 'Drizzle': return '🌦️';
      case 'Thunderstorm': return '⛈️';
      default: return '🌫️';
    }
  }

  private hourLabel(h: number): string {
    if (h === 0) return '12 AM';
    if (h < 12) return `${h} AM`;
    if (h === 12) return '12 PM';
    return `${h - 12} PM`;
  }

  private load(): Cache {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
  }

  private save(c: Cache) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch {}
  }

  private base() {
    return `lat=${ANGAT.lat}&lon=${ANGAT.lon}&units=metric&appid=${OPENWEATHER_KEY}`;
  }

  private async fetchCurrent() {
    const res = await fetch(`https://api.openweathermap.org/data/2.5/weather?${this.base()}`);
    if (!res.ok) throw new Error('current failed: ' + res.status);
    const cur = await res.json();
    return {
      temp: Math.round(cur.main.temp),
      feels: Math.round(cur.main.feels_like),
      desc: cur.weather[0].description,
      icon: this.emoji(cur.weather[0].main),
      humidity: cur.main.humidity,
      wind: Math.round(cur.wind.speed * 3.6),
    };
  }

  private async fetchForecast(): Promise<{ hours: HourForecast[]; days: DayForecast[] }> {
    const res = await fetch(`https://api.openweathermap.org/data/2.5/forecast?${this.base()}`);
    if (!res.ok) throw new Error('forecast failed: ' + res.status);
    const fc = await res.json();
    const tz: number = fc.city?.timezone ?? 0;

    // next 24 hours (8 slots of 3 hours)
    const hours: HourForecast[] = fc.list.slice(0, 8).map((e: any) => ({
      time: this.hourLabel(new Date((e.dt + tz) * 1000).getUTCHours()),
      icon: this.emoji(e.weather[0].main),
      temp: Math.round(e.main.temp),
      rain: Math.round((e.pop ?? 0) * 100),
    }));

    // group by local day
    const byDay = new Map<string, any[]>();
    for (const e of fc.list) {
      const key = new Date((e.dt + tz) * 1000).toISOString().slice(0, 10);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key)!.push(e);
    }
    const todayKey = new Date(Date.now() + tz * 1000).toISOString().slice(0, 10);

    const days: DayForecast[] = [...byDay.entries()].slice(0, 5).map(([key, items]) => {
      const temps = items.map(i => i.main.temp);
      const counts: Record<string, number> = {};
      items.forEach(i => {
        const m = i.weather[0].main;
        counts[m] = (counts[m] ?? 0) + 1;
      });
      const main = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
      return {
        label: key === todayKey
          ? 'Today'
          : new Date(key + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
        icon: this.emoji(main),
        min: Math.round(Math.min(...temps)),
        max: Math.round(Math.max(...temps)),
        rain: Math.round(Math.max(...items.map(i => i.pop ?? 0)) * 100),
      };
    });

    return { hours, days };
  }

  /** Uses saved data when it is fresh enough; only calls the API when needed. */
  async get(): Promise<WeatherData | null> {
    const cache = this.load();
    const now = Date.now();
    let usedCache = true;

    if (!cache.current || !cache.currentAt || now - cache.currentAt > CURRENT_TTL) {
      try {
        cache.current = await this.fetchCurrent();
        cache.currentAt = now;
        usedCache = false;
      } catch (e) {
        console.error('current weather error', e);
      }
    }

    if (!cache.days || !cache.hours || !cache.forecastAt || now - cache.forecastAt > FORECAST_TTL) {
      try {
        const f = await this.fetchForecast();
        cache.hours = f.hours;
        cache.days = f.days;
        cache.forecastAt = now;
        usedCache = false;
      } catch (e) {
        console.error('forecast error', e);
      }
    }

    this.save(cache);

    if (!cache.current) return null;

    return {
      ...cache.current,
      precipNow: cache.hours?.[0]?.rain ?? 0,
      hours: cache.hours ?? [],
      days: cache.days ?? [],
      updated: cache.currentAt ?? now,
      fromCache: usedCache && now - (cache.currentAt ?? 0) > CURRENT_TTL,
    };
  }
}