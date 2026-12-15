import { useEffect, useState } from 'react';

/**
 * Referans sayımlı + sekme görünürlüğüne duyarlı (visibilitychange) canlı SSE deposu.
 * - Sadece ilgili sekme açıkken (subs.size > 0) ve tarayıcı sekmesi görünürken (!document.hidden)
 *   SSE akışını açık tutar; arka planda veya başka sekmedeyken akışı duraklatır (0 byte trafik).
 */
export function createLiveStreamStore({ fetchUrl, streamUrl, fallbackMs = 15_000, graceMs = 2000 }) {
  let state = { data: null, status: 'connecting' };
  const subs = new Set();
  let es = null;
  let lastPushAt = 0;
  let pollTimer = null;
  let closeTimer = null;
  let visBound = false;

  const notify = () => {
    for (const fn of subs) fn();
  };

  const isVisible = () => typeof document === 'undefined' || !document.hidden;

  const fetchOnce = async () => {
    if (!isVisible() || subs.size === 0) return;
    try {
      const r = await fetch(fetchUrl, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      state = { data: j, status: Date.now() - lastPushAt < 12_000 ? 'live' : 'polling' };
      notify();
    } catch {
      if (!state.data) {
        state = { ...state, status: 'error' };
        notify();
      }
    }
  };

  const stopStream = () => {
    if (es) {
      try {
        es.close();
      } catch {}
      es = null;
    }
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const startStream = () => {
    if (typeof window === 'undefined' || subs.size === 0 || !isVisible()) return;
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (!state.data) fetchOnce();
    if (!es && typeof EventSource !== 'undefined') {
      try {
        const stream = new EventSource(streamUrl);
        es = stream;
        stream.onmessage = (e) => {
          try {
            const j = JSON.parse(e.data);
            lastPushAt = Date.now();
            state = { data: j, status: 'live' };
            notify();
          } catch {}
        };
        stream.onerror = () => {
          if (stream.readyState === 2) {
            stream.close();
            if (es === stream) es = null;
          }
        };
      } catch {
        es = null;
      }
    }
    if (!pollTimer) {
      pollTimer = window.setInterval(() => {
        if (!isVisible() || subs.size === 0) return;
        if (Date.now() - lastPushAt > fallbackMs) {
          fetchOnce();
          if (!es) startStream();
        }
      }, fallbackMs);
    }
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopStream();
    } else if (subs.size > 0) {
      startStream();
    }
  };

  const bindVis = () => {
    if (visBound || typeof document === 'undefined') return;
    visBound = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
  };

  function useStream(enabled = true) {
    const [, setTick] = useState(0);
    useEffect(() => {
      if (!enabled) return undefined;
      bindVis();
      const fn = () => setTick((t) => t + 1);
      subs.add(fn);
      startStream();
      return () => {
        subs.delete(fn);
        if (subs.size === 0) {
          closeTimer = window.setTimeout(() => {
            closeTimer = null;
            if (subs.size === 0) stopStream();
          }, graceMs);
        }
      };
    }, [enabled]);
    return state;
  }

  function setData(nextData, nextStatus = 'live') {
    lastPushAt = Date.now();
    state = { data: nextData, status: nextStatus };
    notify();
  }

  return { useStream, setData, getState: () => state };
}
