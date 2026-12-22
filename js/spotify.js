// Spotify: Anmeldung (PKCE, ohne Server und ohne Geheimschlüssel), Playlists, Suche, Wiedergabe.
// Die Wiedergabe läuft über Spotifys eigenen Player. Spotify gibt keinen Rohton heraus und
// untersagt Mixen/Überblenden, deshalb laufen Decks und Spotify nie gleichzeitig.

const API = 'https://api.spotify.com/v1';
const ACCOUNTS = 'https://accounts.spotify.com';
const SCOPES =
  'streaming user-read-email user-read-private user-library-read playlist-read-private ' +
  'playlist-read-collaborative user-read-playback-state user-modify-playback-state';

const b64 = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(48)));

export class Spotify extends EventTarget {
  user = null;
  state = null;
  deviceId = null;
  playlists = [];

  get clientId() { return localStorage.getItem('spotifyClientId') || ''; }
  set clientId(v) { localStorage.setItem('spotifyClientId', v.trim()); }
  get redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  get token() { return JSON.parse(localStorage.getItem('spotifyToken') || 'null'); }
  get connected() { return !!this.user; }

  changed() { this.dispatchEvent(new Event('change')); }

  async login() {
    if (!/^[0-9a-f]{32}$/i.test(this.clientId)) throw new Error('Bitte zuerst eine gültige Client-ID eintragen (32 Zeichen).');
    const verifier = random(), state = random();
    sessionStorage.setItem('spotifyAuth', JSON.stringify({ verifier, state }));
    const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    location.href = `${ACCOUNTS}/authorize?` + new URLSearchParams({
      client_id: this.clientId, response_type: 'code', redirect_uri: this.redirectUri,
      scope: SCOPES, state, code_challenge_method: 'S256', code_challenge: challenge,
    });
  }

  // Beim Start: Rückkehr von der Spotify-Anmeldung verarbeiten oder Sitzung fortsetzen
  async init() {
    const q = new URLSearchParams(location.search);
    if (q.has('state') && (q.has('code') || q.has('error'))) {
      history.replaceState(null, '', this.redirectUri);
      const auth = JSON.parse(sessionStorage.getItem('spotifyAuth') || 'null');
      sessionStorage.removeItem('spotifyAuth');
      if (q.has('error')) throw new Error('Spotify-Anmeldung abgebrochen.');
      if (!auth || auth.state !== q.get('state')) throw new Error('Spotify-Anmeldung ungültig. Bitte erneut verbinden.');
      await this.requestToken({
        grant_type: 'authorization_code', code: q.get('code'),
        redirect_uri: this.redirectUri, code_verifier: auth.verifier,
      });
    }
    if (!this.token) return false;
    this.user = await this.api('/me');
    this.changed();
    this.startPlayer().catch((e) => this.fail(e));
    await this.loadPlaylists();
    return true;
  }

  fail(e) {
    this.dispatchEvent(new CustomEvent('error', { detail: e.message || String(e) }));
  }

  async requestToken(params) {
    const res = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST', body: new URLSearchParams({ client_id: this.clientId, ...params }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (j.error === 'invalid_grant') this.logout();
      throw new Error('Spotify-Anmeldung fehlgeschlagen: ' + (j.error_description || res.status));
    }
    localStorage.setItem('spotifyToken', JSON.stringify({
      access: j.access_token,
      refresh: j.refresh_token || this.token?.refresh,
      expires: Date.now() + (j.expires_in - 60) * 1000,
    }));
  }

  async accessToken() {
    if (!this.token) throw new Error('Nicht mit Spotify verbunden.');
    if (Date.now() > this.token.expires) {
      this.refreshing ??= this.requestToken({ grant_type: 'refresh_token', refresh_token: this.token.refresh })
        .finally(() => (this.refreshing = null));
      await this.refreshing;
    }
    return this.token.access;
  }

  async api(path, { method = 'GET', body } = {}) {
    const url = path.startsWith(API + '/') ? path : API + path;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + (await this.accessToken()),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
    if (res.status === 429) throw new Error('Spotify: zu viele Anfragen. Bitte kurz warten.');
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch {}
    if (!res.ok) {
      const hint = res.status === 403 ? ' (Premium nötig oder Konto nicht in der Spotify-App freigeschaltet)' : '';
      throw new Error(`Spotify: ${j?.error?.message || res.status}${hint}`);
    }
    return j;
  }

  async loadPlaylists() {
    this.playlists = [];
    let url = '/me/playlists?limit=50';
    while (url && this.playlists.length < 500) {
      const page = await this.api(url);
      this.playlists.push(...page.items.filter(Boolean).map((p) => ({ id: p.id, name: p.name })));
      url = page.next;
    }
    this.changed();
  }

  // source: { kind: 'liked' } | { kind: 'playlist', id } | { kind: 'search', q } | { next }
  async tracks(source) {
    const path = source.next || {
      liked: () => '/me/tracks?limit=50',
      playlist: () => `/playlists/${encodeURIComponent(source.id)}/items?limit=50`,
      search: () => '/search?' + new URLSearchParams({ type: 'track', limit: 10, q: source.q }),
    }[source.kind]();
    const j = await this.api(path);
    const page = j.tracks || j;
    const list = (page.items || [])
      .map((e) => e?.item || e?.track || e)
      .filter((t) => t?.type === 'track' && t.uri && !t.is_local)
      .map((t) => ({
        uri: t.uri, title: t.name, artist: t.artists.map((a) => a.name).join(', '),
        album: t.album?.name || '', duration: t.duration_ms / 1000,
        cover: t.album?.images?.at(-1)?.url, link: t.external_urls?.spotify,
      }));
    return { list, next: page.next };
  }

  startPlayer() {
    if (this.player) return Promise.resolve();
    return new Promise((resolve, reject) => {
      window.onSpotifyWebPlaybackSDKReady = () => {
        const p = (this.player = new window.Spotify.Player({
          name: 'PulseDeck', volume: 0.7,
          getOAuthToken: (cb) => this.accessToken().then(cb, (e) => this.fail(e)),
        }));
        p.addListener('ready', ({ device_id }) => { this.deviceId = device_id; this.changed(); resolve(); });
        p.addListener('not_ready', () => { this.deviceId = null; this.changed(); });
        p.addListener('player_state_changed', (s) => {
          this.state = s;
          if (s && !s.paused) this.onStart?.();
          this.changed();
        });
        for (const t of ['initialization_error', 'authentication_error', 'account_error', 'playback_error'])
          p.addListener(t, ({ message }) => this.fail(
            new Error(t === 'account_error' ? 'Spotify-Wiedergabe braucht ein Premium-Konto.' : 'Spotify-Player: ' + message)));
        p.connect();
      };
      const s = document.createElement('script');
      s.src = 'https://sdk.scdn.co/spotify-player.js';
      s.onerror = () => reject(new Error('Spotify-Player konnte nicht geladen werden (Werbeblocker?).'));
      document.head.append(s);
    });
  }

  async play(list, index) {
    this.player?.activateElement(); // nötig auf iPhone/iPad, muss direkt im Tippen passieren
    if (!this.deviceId) throw new Error('Spotify-Player ist noch nicht bereit.');
    this.onStart?.();
    await this.api('/me/player/play?device_id=' + encodeURIComponent(this.deviceId), {
      method: 'PUT', body: { uris: list.slice(index, index + 50).map((t) => t.uri) },
    });
  }

  toggle() { this.player?.activateElement(); return this.player?.togglePlay(); }
  next() { return this.player?.nextTrack(); }
  prev() { return this.player?.previousTrack(); }
  pause() { if (this.state && !this.state.paused) return this.player?.pause(); }

  logout() {
    localStorage.removeItem('spotifyToken');
    this.player?.disconnect();
    this.player = this.user = this.state = this.deviceId = null;
    this.playlists = [];
    this.changed();
  }
}
