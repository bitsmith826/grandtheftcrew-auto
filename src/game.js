import { createCampaign, step, summary, simulate } from '../game_engine/campaign.js';
import * as Run from '../game_engine/sim.js';
import * as Shoot from '../game_engine/shoot/sim.js';
import { api } from './api.js';

function humanRunAction(s, state) {
  let act = 0;
  if (s.tick >= s.shotReadyAt) {
    const t = s.obstacles.find((o) => o.need === 'B' && !o.cleared && !o.touched);
    if (t) {
      if (state.shootTarget !== t) {
        state.shootTarget = t;
        state.shootLead = 210 + Math.random() * 80;
      }
      const lead = t.x - (s.dist + 18);
      if (lead > 10 && lead <= state.shootLead) act |= 2;
    }
  }
  if (s.tick >= s.canJumpAt && !(s.y > 0 || s.vy > 0)) {
    const t = s.obstacles.find((o) => o.need === 'A' && !o.touched);
    if (t) {
      if (state.jumpTarget !== t) {
        state.jumpTarget = t;
        const maxLead = Math.max(20, (s.jumpPx - t.w) * 0.5);
        state.jumpDelay = Math.random() * Math.min(28, maxLead * 0.45);
      }
      const rawAct = Run.botAction(s, 260);
      if (rawAct & 1) {
        const lead = t.x - (s.dist + 18);
        const slack = (s.jumpPx - t.w) * 0.5;
        if (lead <= slack - state.jumpDelay) act |= 1;
      }
    }
    // Also jump for safe air coins when no immediate obstacle is in landing zone
    if (!(act & 1) && s.coins?.length) {
      const airCoin = s.coins.find((c) => c.air && !c.taken && c.x - s.dist > 10 && c.x - s.dist < 90);
      if (airCoin) {
        const nextObs = s.obstacles.find((o) => !o.touched && o.x > s.dist);
        if (!nextObs || nextObs.x - s.dist > s.jumpPx + 120) {
          act |= 1;
        }
      }
    }
  }
  return act;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wouldHitGhost(s, x, y) {
  for (const e of s.enemies) {
    if (e.ghost && e.state !== 'dead') {
      const bx = Shoot.enemyBox(e);
      if (x >= bx.x0 - 20 && x <= bx.x1 + 20 && y >= bx.y0 - 20 && y <= bx.y1 + 20) {
        return true;
      }
    }
  }
  return false;
}

function wouldHitCiv(s, x, y) {
  for (const e of s.enemies) {
    if (e.kind === 'civ' && e.state !== 'dead') {
      const bx = Shoot.enemyBox(e);
      if (x >= bx.x0 - 10 && x <= bx.x1 + 10 && y >= bx.y0 - 10 && y <= bx.y1 + 10) {
        return true;
      }
    }
  }
  return false;
}

// Humanizer Action Generators: Simulates realistic human aim, latency, cooldown, and tactical choices
function humanShootAction(s, state) {
  if (s.phase !== 'fight') return null;
  if (s.ammo === 0 && s.tick >= s.reloadUntil) return { type: 2, x: 0, y: 0 };
  if (s.tick < s.reloadUntil) return null;

  // Enforce human minimum inter-shot cooldown (~230ms - 400ms)
  if (s.tick - state.lastShotTick < state.nextShotGap) return null;

  // Preemptive reload when safe and ammo is low
  const activeAimers = s.enemies.filter((e) => !e.ghost && e.kind !== 'civ' && e.state === 'aim');
  if (activeAimers.length === 0 && s.ammo <= 3 && s.tick >= s.reloadUntil && Math.random() < 0.25) {
    return { type: 2, x: 0, y: 0 };
  }

  let act = null;

  // Intercept incoming bottle/projectile naturally (70% chance, realistic spread)
  for (const p of s.projectiles) {
    if (p.t > 22 && Math.random() < 0.7) {
      const q = Shoot.projPos(p);
      const candX = Math.round(q.x + (Math.random() - 0.5) * 14);
      const candY = Math.round(q.y + (Math.random() - 0.5) * 14);
      if (!wouldHitGhost(s, candX, candY) && !wouldHitCiv(s, candX, candY)) {
        act = { type: 1, x: candX, y: candY };
        break;
      }
    }
  }

  // Realistic human reaction time (22-45 ticks = ~366ms-750ms) and natural headshot/miss spread
  if (!act) {
    const humanDelay = 22 + Math.floor(Math.random() * 24);
    const targets = s.enemies.filter(
      (e) => !e.ghost && e.kind !== 'civ' && e.state === 'aim' && e.t >= Math.min(humanDelay, e.aim - 6)
    );

    if (targets.length) {
      const e = targets.sort((a, b) => b.t / b.aim - a.t / a.aim)[0];
      const bx = Shoot.enemyBox(e);
      const w = bx.x1 - bx.x0;

      for (let attempt = 0; attempt < 5; attempt++) {
        const isMiss = Math.random() < 0.14;
        const isHeadshot = !isMiss && Math.random() < 0.35;
        const tx = (bx.x0 + bx.x1) / 2 + (isMiss ? (Math.random() < 0.5 ? -w : w) : (Math.random() - 0.5) * (w * 0.55));
        const ty = isHeadshot ? bx.y0 + (bx.headY - bx.y0) * (0.3 + Math.random() * 0.4) : bx.headY + 12 + Math.random() * 26;
        const candX = Math.round(tx);
        const candY = Math.round(ty);
        if (!wouldHitGhost(s, candX, candY) && !wouldHitCiv(s, candX, candY)) {
          act = { type: 1, x: candX, y: candY };
          break;
        }
      }
    }
  }

  // Boss targeting (El Chulo, Gemelos, Trump, etc.) with organic body/head spread
  if (!act) {
    const bb = s.bosses.find((b) => b.state === 'fight' && !(b.kind === 'trump' && b.phase !== 'shout'));
    if (bb) {
      const bx = Shoot.bossBox(bb);
      const isHead = Math.random() < 0.35;
      const candX = Math.round((bx.x0 + bx.x1) / 2 + (Math.random() - 0.5) * 44);
      const candY = Math.round(isHead ? bx.y0 + 25 + Math.random() * 40 : bx.headY + 15 + Math.random() * 45);
      if (!wouldHitGhost(s, candX, candY)) {
        act = { type: 1, x: candX, y: candY };
      }
    }
  }

  if (act) {
    state.lastShotTick = s.tick;
    state.nextShotGap = 14 + Math.floor(Math.random() * 10);
  }
  return act;
}

// 1. Quick run (~14s) to quickly unlock daily check-in
export async function executeQuickRun(account, onProgress) {
  const who = account.who || 'dog';
  const start = await api.startRun(account.token, who, account.device);
  if (!start.runId) {
    throw new Error('Gagal mendapatkan tiket game dari server');
  }

  const cfg = { seed: start.seed, who };
  const camp = createCampaign(cfg);
  const expectedSim = simulate(cfg, []);

  const totalTicks = expectedSim.ticks;
  const startTime = Date.now();
  let beatSent = 0;
  let lastBeatTick = 0;

  while (camp.alive) {
    for (let t = 0; t < 60; t++) {
      if (!camp.alive) break;
      step(camp, null);
    }

    const elapsed = Date.now() - startTime;
    const expectedElapsed = (camp.tick / 60) * 1000;
    const wait = expectedElapsed - elapsed;
    if (wait > 0) await sleep(wait);

    // Send heartbeat every 5 seconds (300 ticks) or at run end to minimize API load
    if (camp.tick - lastBeatTick >= 300 || !camp.alive) {
      lastBeatTick = camp.tick;
      try {
        await api.beat({
          token: account.token,
          runId: start.runId,
          tick: camp.tick,
          inputs: [],
          mark: null,
          from: beatSent,
        });
      } catch {}
    }

    if (onProgress) {
      const pct = Math.min(100, Math.round((camp.tick / totalTicks) * 100));
      onProgress({ tick: camp.tick, totalTicks, percent: pct, score: camp.score });
    }
  }

  const result = summary(camp);
  const finish = await api.finishRun({
    token: account.token,
    runId: start.runId,
    inputs: camp.inputs,
    clientScore: result.score,
    device: account.device,
  });

  return {
    accepted: finish.status === 'accepted',
    status: finish.status,
    score: finish.score || result.score,
    best: finish.best,
  };
}

// 2. Humanized Boost Run:
//    - targetLevels=1 (default, ~90s) -> ~20.000+ points
//    - targetLevels=3 (~5m) -> ~70.000+ points
//    - targetLevels=5 / fullCampaign=true (~9m) -> ~115.000 - 140.000+ points
export async function executeBoostRun(account, onProgress, options = {}) {
  const { fullCampaign = false, targetLevels = fullCampaign ? 5 : 1 } = options;
  const who = account.who || 'dog';
  const start = await api.startRun(account.token, who, account.device);
  if (!start.runId) {
    throw new Error('Gagal mendapatkan tiket game dari server');
  }

  const cfg = { seed: start.seed, who };
  const camp = createCampaign(cfg);
  const startTime = Date.now();
  let beatSent = 0;
  let runState = {};
  let shootState = { lastSim: null, lastShotTick: -100, nextShotGap: 15 };

  const shouldContinueBoost = () => camp.alive && camp.level < targetLevels;

  while (shouldContinueBoost()) {
    for (let t = 0; t < 60; t++) {
      if (!shouldContinueBoost()) break;
      let input = null;

      if (camp.seg === 'run') {
        const act = humanRunAction(camp.sim, runState);
        if (act) input = { k: 0, act };
      } else if (camp.seg === 'shoot') {
        if (shootState.lastSim !== camp.sim) {
          shootState = { lastSim: camp.sim, lastShotTick: -100, nextShotGap: 15 };
        }
        const act = humanShootAction(camp.sim, shootState);
        if (act) input = { k: 1, ...act };
      }

      step(camp, input);
    }

    const elapsed = Date.now() - startTime;
    const expectedElapsed = (camp.tick / 60) * 1000;
    const wait = expectedElapsed - elapsed;
    if (wait > 0) await sleep(wait);

    // Send heartbeat every 1 second (60 ticks) to match server real-time cadence
    const from = beatSent;
    const upto = camp.inputs.length;
    const chunk = camp.inputs.slice(from, upto);

    try {
      await api.beat({
        token: account.token,
        runId: start.runId,
        tick: camp.tick,
        inputs: chunk,
        from,
      });
      beatSent = upto;
    } catch {}

    if (onProgress) {
      onProgress({
        tick: camp.tick,
        level: camp.level,
        score: camp.score,
        seg: camp.seg,
        lives: camp.lives,
        inputsCount: camp.inputs.length,
      });
    }
  }

  // Conclude session naturally after target level clear (when not fullCampaign)
  while (camp.alive) {
    for (let t = 0; t < 60; t++) {
      if (!camp.alive) break;
      step(camp, null);
    }
    const elapsed = Date.now() - startTime;
    const expectedElapsed = (camp.tick / 60) * 1000;
    const wait = expectedElapsed - elapsed;
    if (wait > 0) await sleep(wait);

    const from = beatSent;
    const upto = camp.inputs.length;
    const chunk = camp.inputs.slice(from, upto);

    try {
      await api.beat({
        token: account.token,
        runId: start.runId,
        tick: camp.tick,
        inputs: chunk,
        from,
      });
      beatSent = upto;
    } catch {}
  }

  const result = summary(camp);
  const finish = await api.finishRun({
    token: account.token,
    runId: start.runId,
    inputs: camp.inputs,
    clientScore: result.score,
    device: account.device,
  });

  return {
    accepted: finish.status === 'accepted',
    status: finish.status,
    reason: finish.reason || finish.message || '',
    score: finish.score || result.score,
    best: finish.best || finish.score || result.score,
  };
}
