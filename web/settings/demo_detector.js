// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// Replay already-averaged 64 us samples, starting with a settled baseline.
// Keep the window, lock and threshold rules in sync with firmware/src/detector.c.
(function (root) {
  'use strict';
  const { ACCEPTED, REJ_LOCK, REJ_XTALK } = root.KTaikoProto.FLAGS;
  const channels = [0, 1, 2, 3];
  const frames = (ms) => Math.ceil(ms * 1000 / 64);
  const pct = (peak, percent) => Math.floor(peak * 256 * percent / 100);

  function makeDetector(base) {
    const state = base.map((v) => ({
      base: v * 256, env: 0, dyn: 0, ring: 0, until: 0, clip: -Infinity,
      hitPeak: 0, rejectedUntil: 0, peak: 0, first: Infinity, fall: 0,
    }));
    const last = [-Infinity, -Infinity], winner = [-1, -1];
    let frame = 0, start = -1, end = 0;
    let cfg, scan, refractory, decay, lock, same, ratios;

    function configure(p) {
      cfg = p;
      scan = Math.ceil(p.scan_us / 64);
      refractory = frames(p.refractory_ms);
      decay = Math.floor(Math.exp(-0.064 / p.dyn_tau_ms) * 65536);
      lock = frames(p.face_rim_lock_ms);
      same = [frames(p.face_lock_ms), frames(p.rim_lock_ms)];
      state.forEach((s, c) => {
        s.role = p['ch_role' + c];
        s.kind = s.role === 1 || s.role === 2 ? 0 : 1;
        s.gain = p['ch_gain' + c];
        s.threshold = p['ch_threshold' + c];
      });
      ratios = state.map((src) => state.map((dst) => {
        const left = src.role < 2;
        if (left !== (dst.role < 2)) return left ? p.xtalk_l2r_pct : p.xtalk_r2l_pct;
        if (left) return src.kind ? p.rim_to_face_l_pct : p.face_to_rim_l_pct;
        return src.kind ? p.rim_to_face_r_pct : p.face_to_rim_r_pct;
      }));
    }

    function hold(j, peak) {
      state[j].hitPeak = peak;
      for (const c of channels) {
        const ratio = c === j ? cfg.dyn_start_pct : Math.max(cfg.cross_mask_pct, ratios[j][c]);
        state[c].dyn = Math.max(state[c].dyn, pct(peak, ratio));
      }
    }

    function decide() {
      const early = frame + 1 < end;
      if (early && (!cfg.early_decide || frame - start < 2)) return;
      // First crossing wins a lock. Break same-frame ties by peak, then channel order.
      const first = [-1, -1];
      function before(c, j) {
        return j < 0 || state[c].first < state[j].first ||
          (state[c].first === state[j].first && state[c].peak > state[j].peak);
      }
      for (const c of channels) {
        const s = state[c];
        if (s.first !== Infinity && before(c, first[s.kind])) first[s.kind] = c;
      }
      const kind = lock && first[0] >= 0 && first[1] >= 0 ? (before(first[1], first[0]) ? 1 : 0) : -1;
      const excluded = (s, c) => (kind >= 0 && s.kind !== kind) ||
        (same[s.kind] && first[s.kind] >= 0 && first[s.kind] !== c);
      const eligible = channels.filter((c) => !excluded(state[c], c) &&
        (state[c].first !== Infinity || state[c].free));
      if (early) {
        const j = eligible.reduce((a, b) => state[b].peak > state[a].peak ? b : a);
        const lead = state[j];
        if (lead.first === Infinity || lead.fall < 2) return;
        if (same[lead.kind] && state.some((s) => s !== lead && s.kind === lead.kind && s.first === lead.first)) return;
        const other = first[1 - lead.kind];
        const leadsKind = other < 0 || state[first[lead.kind]].first < state[other].first;
        if (eligible.some((c) => c !== j && !(lock && leadsKind && state[c].kind !== lead.kind) &&
            state[c].peak * 100 >= lead.peak * ratios[j][c])) return;
      }
      const events = [];
      const mask = pct(Math.max(...state.map((s) => s.peak)), cfg.cross_mask_pct);
      for (const c of channels) {
        const s = state[c];
        s.dyn = Math.max(s.dyn, mask);
        if (s.first === Infinity) continue;
        let flags = ACCEPTED;
        if (excluded(s, c)) flags = REJ_LOCK;
        else if (eligible.some((j) => j !== c && s.peak * 100 < state[j].peak * ratios[j][c])) flags = REJ_XTALK;
        events.push({ ch: c, role: s.role, flags, peak: s.peak, delayFrames: frame + 1 - start });
        if (flags === ACCEPTED) {
          last[s.kind] = start;
          winner[s.kind] = c;
          s.until = Math.max(start + refractory, s.clip >= start ? s.clip + 47 : 0);
          hold(c, s.peak);
        } else {
          s.dyn = Math.max(s.dyn, s.peak * 256);
          s.rejectedUntil = end;
        }
      }
      start = -1;
      return events;
    }

    function sample(x) {
      let events;
      for (const c of channels) {
        const s = state[c];
        const diff = x[c] * 256 - s.base;
        s.env = Math.floor(Math.abs(diff) * s.gain / 25600);
        s.clipped = x[c] <= 8 || x[c] >= 4087;
        if (s.clipped) {
          s.clip = frame;
          if (frame < s.until) s.until = Math.max(s.until, frame + 47);
        } else if (start < 0 && diff) {
          const shift = s.env * 256 < Math.max(s.dyn, s.threshold * 256) ? 10 : 15;
          s.base += Math.sign(diff) * Math.max(1, Math.abs(diff) >> shift);
        }
        if (frame < s.until && s.env > s.hitPeak) hold(c, s.env);
        if (frame < s.rejectedUntil) s.dyn = Math.max(s.dyn, s.env * 256);
        s.free = frame >= s.until && frame - last[1 - s.kind] >= lock &&
          (winner[s.kind] === c || frame - last[s.kind] >= same[s.kind]);
      }
      // Update all thresholds before checking for crossings on any channel.
      for (const s of state) {
        if (!s.free || s.env < s.threshold || s.env * 256 < s.dyn) continue;
        if (start < 0) {
          start = frame;
          end = frame + scan;
          for (const t of state) {
            t.peak = t.fall = t.rejectedUntil = 0;
            t.first = Infinity;
          }
        }
        if (s.first === Infinity) s.first = frame;
      }
      if (start >= 0) {
        for (const s of state) {
          if (!s.free && s.first === Infinity) continue;
          if (s.env > s.peak) { s.peak = s.env; s.fall = 0; }
          else s.fall++;
        }
        events = decide();
      }
      frame++;
      for (const s of state) {
        s.dyn = Math.floor(s.dyn * decay / 65536);
        s.ring = Math.max(s.env * 256, Math.floor(s.ring * 64495 / 65536));
        if (frame === s.until) s.dyn = Math.max(s.dyn, Math.floor(s.ring * 1.25));
        s.refractory = frame < s.until;
      }
      return events;
    }
    return { configure, sample, state };
  }

  root.KTaikoDemoDetector = makeDetector;
})(window);
