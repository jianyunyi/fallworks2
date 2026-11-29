# FALLWORKS — a physics sandbox workshop

[![make.fun · best-physics-sandbox-game-20261129-0300](https://make.fun/badge/best-physics-sandbox-game-20261129-0300.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)
[![rank](https://make.fun/badge/best-physics-sandbox-game-20261129-0300/jianyunyi/fallworks2/rank.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)
[![reward](https://make.fun/badge/best-physics-sandbox-game-20261129-0300/jianyunyi/fallworks2/reward.svg)](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300?utm_source=github&utm_medium=readme&utm_campaign=best-physics-sandbox-game-20261129-0300)

An original physics sandbox that runs entirely in the browser — a hand-written rigid-body engine (gravity, friction, restitution, SAT box collisions, circle collisions, sequential-impulse solver at 120 Hz substeps), no libraries, no build step, no network.

## Play

- **Build** with the toolbar: crates, planks (drag to size and angle them), balls — or grab any body with the Move tool and throw it.
- **Wreck** what you built: drop bombs (they ignite on hard impact or burn a 1.6 s fuse, with a visible blast-radius ring), release the crane **wrecking ball**, shake the world, or flip gravity (Normal / Moon / Zero-G / Reverse).
- **Five workshop scenes** to start from: Crate Tower, Plank Bridge (with a working two-wheeled cart), Pyramid, Domino Run and Cart Ramp.
- **Demolition scoring**: displaced and smashed bodies score, structure collapses pay a bonus, and every event lands in the Demolition Ledger. Slow motion on `S`, pause on `Space`, zoom with the wheel, pan with right-drag.

## Run it

Any static file server with `game/` at its root works. With Node 22:

```
node serve.ts
```

then open http://localhost:8080. Or serve `game/` with any static server and open `index.html`.

`main.ts` is the hand-in program: it verifies the inputs, copies `game/` and `screenshots/` to the output directory and writes `dossier.json` using the vendored `vendor/makefun-game.ts`.

## Layout

- `game/` — the game itself (plain HTML, CSS and one JavaScript file; no dependencies)
- `screenshots/` — captures of the running game
- `vendor/makefun-game.ts` — the make.fun dossier library, copied from the bounty kit unchanged
- `main.ts` — the hand-in program described above

MIT licensed.
