/* Warehouse — beat library: house drum grooves and fills to start a pattern from.
   Nothing here loads on its own; the Browser (Beats) and the drum crew load a beat
   into a drum pattern only when asked. All grooves are generic genre patterns.

   Step notation, one character per 16th step (spaces are only for reading):
     .  off     g  ghost     o  soft     x  normal     X  accent
   A row shorter than the beat repeats (a 16-step row fills a 2- or 4-bar beat).
   c: chance per step, 1-9 = 10-90% (. = always).   r: ratchet per step, 2-4 hits (. = one). */
(function () {
  'use strict';
  const HS = window.HS;

  const GROUPS = [
    'Classic & Chicago', 'Deep house', 'Tech house', 'Garage & shuffle', 'Afro & tribal', 'Progressive & festival',
    'Bass house', 'Disco & filter', 'Minimal & micro', 'Melodic & organic', 'Breaks & broken', 'Breakdowns', 'Fills & builds'
  ];
  const FOUR = 'x... x... x... x...';
  const OFF = '..x. ..x. ..x. ..x.';
  const B24 = '.... x... .... x...';
  const SHK = 'gogo gogo gogo gogo';

  /* G(id, name, group, bpm, swing, kit, bars, rows, extra) */
  const list = [];
  function G(id, name, grp, bpm, swing, kit, bars, v, x) {
    list.push(Object.assign({ id, name, grp: GROUPS[grp], bpm, swing, kit, len: bars * 16, v }, x || {}));
  }

  /* ---------- classic & chicago ---------- */
  G('four-floor', 'Four to the floor', 0, 124, 54, 'club', 1,
    { kick: FOUR, clap: B24, ohh: OFF, chh: '.g.. .g.. .g.. .g..' },
    { d: 'The foundation: kick on every beat, clap on 2 and 4, open hats on the offbeats.' });
  G('chicago-jack', 'Chicago jack', 0, 122, 58, 'raw', 1,
    { kick: FOUR, clap: B24, chh: 'ogxg ogxg ogxg ogxg', rim: '...x ..x. ...x .x..', snare: '.... .... .... ..g.' },
    { d: 'Swung 16th hats with offbeat accents and a jacking rimshot.' });
  G('warehouse-909', 'Warehouse 909', 0, 126, 54, 'club', 2,
    { kick: 'x... x... x... x... x... x... x... x.g.', clap: B24, snare: '.... ...g .... .g.. .... ...g .... .gog', ohh: OFF, chh: 'xg.. xg.. xg.. xg..' },
    { d: 'Two-bar groove with ghost snares and a kick pickup into the next bar.' });
  G('piano-bounce', 'Piano house bounce', 0, 124, 56, 'club', 2,
    { kick: FOUR, clap: '.... x... .... x... .... x... .... x..o', shk: SHK, ohh: OFF, perc: '.... ..x. .x.. .... .... ..x. .x.. x.x.' },
    { d: 'Uplifting bounce: shaker 16ths and answering congas.' });
  G('acid-warehouse', 'Acid warehouse', 0, 128, 52, 'raw', 1,
    { kick: FOUR, clap: B24, chh: 'oxgx oxgx oxgx oxgx', rim: '..x. .... x... ..x.' },
    { r: { chh: '.... .... .... ...2' }, d: 'Driving 16th hats with a ratchet at the end of the bar. Made for 303-style lines.' });
  G('jackin-swing', 'Jackin’ swing', 0, 120, 62, 'raw', 1,
    { kick: 'x... x... x... x..g', clap: B24, snare: '..g. ...g ..g. .g..', chh: 'x.o. x.o. x.o. x.o.', rim: '.x.. ..x. .x.. ....' },
    { d: 'Heavily swung jack with ghost snares and a kick pickup.' });

  /* ---------- deep house ---------- */
  G('deep-classic', 'Deep classic', 1, 120, 58, 'deep', 1,
    { kick: FOUR, clap: '.... o... .... o...', rim: '...o ..o. .... ..o.', shk: SHK, ohh: '..o. ..o. ..o. ..o.' },
    { d: 'Soft clap, rimshots and a rolling shaker. Sits back at 120.' });
  G('late-night', 'Late-night shuffle', 1, 118, 62, 'deep', 1,
    { kick: FOUR, snare: '.... x..g .g.. x...', chh: 'o.go o.go o.go o.go', perc: '.... .... ..o. ....' },
    { c: { perc: '.... .... ..6. ....' }, d: 'Shuffled hats and a ghosted snare. Very swung, very late.' });
  G('rimshot-groove', 'Rimshot groove', 1, 122, 56, 'deep', 2,
    { kick: FOUR, clap: B24, rim: '..x. .x.. x..x ..x. ..x. .x.. x..x .x.x', ohh: '..o. ..o. ..o. ..o.', chh: '.g.. .g.. .g.. .g..' },
    { d: 'A two-bar rimshot figure riding over a steady deep kick.' });
  G('deep-congas', 'Deep congas', 1, 120, 56, 'deep', 1,
    { kick: FOUR, clap: '.... o... .... o...', perc: 'o..x ..o. o..x ..x.', shk: SHK, ohh: '..o. ..o. ..o. ..o.' },
    { c: { perc: '.... ..7. .... ....' }, d: 'Warm conga pattern with a 3-3-2 lilt.' });
  G('dusty-deep', 'Dusty deep', 1, 116, 60, 'raw', 1,
    { kick: 'x... x... x... x.g.', snare: B24, chh: 'o.g. o.g. o.go o.g.', rim: '.... ...g .... ..g.' },
    { d: 'Lo-fi deep groove with a lazy snare and ghosted rims.' });
  G('deep-ride', 'Deep ride', 1, 122, 56, 'deep', 1,
    { kick: FOUR, clap: '.... o... .... o...', ride: 'g.x. g.x. g.x. g.x.', shk: '.g.g .g.g .g.g .g.g', rim: '.... ..o. .... .o..' },
    { d: 'A ride cymbal carries the offbeat instead of an open hat.' });

  /* ---------- tech house ---------- */
  G('rolling-tech', 'Rolling tech', 2, 126, 53, 'tech', 1,
    { kick: FOUR, clap: B24, ohh: OFF, shk: SHK, perc: '.... ...x .... ..x.', rim: '..x. .... .x.. ....' },
    { c: { perc: '.... ...7 .... ....' }, d: 'Peak-time roller: open hats, shaker 16ths and syncopated percussion.' });
  G('groovy-tech', 'Groovy tech', 2, 125, 56, 'tech', 1,
    { kick: FOUR, clap: '.... x... .... x..g', ohh: OFF, chh: 'x..g x..g x..g x..g', rim: '.x.. ..x. ...x ..x.', perc: '.... .... ..x. ...x' },
    { d: 'Bouncy tech groove. Closed hats choke the open hats for a tight “tss-t”.' });
  G('tech-ride', 'Tech ride', 2, 127, 52, 'tech', 1,
    { kick: FOUR, clap: B24, ride: OFF, chh: '.g.g .g.g .g.g .g.g', perc: '...x .... ..x. ....' },
    { d: 'Ride on the offbeat over 16th hats: classic peak-time drive.' });
  G('percussive-tech', 'Percussive tech', 2, 126, 55, 'tech', 2,
    { kick: FOUR, clap: B24, ohh: OFF, shk: SHK, perc: 'x..x ..x. .x.. x... x..x ..x. .x.. ..x.', tom: '.... .... ..x. .... .... .... ..x. x...', rim: '..x. ...x .... .x..' },
    { d: 'Two-bar conga and tom conversation over a straight tech beat.' });
  G('skippy-tech', 'Skippy tech', 2, 128, 54, 'tech', 1,
    { kick: FOUR, clap: B24, chh: 'x.gx .gx. x.gx .gx.', ohh: OFF, rim: '.... ...x .... ..x.' },
    { r: { rim: '.... ...2 .... ....' }, d: 'Syncopated hats that skip across the bar, with a ratcheted rim.' });
  G('clap-stack', 'Clap stack', 2, 125, 54, 'tech', 1,
    { kick: FOUR, clap: '.... x..g .... x.g.', ohh: OFF, shk: SHK, perc: '...x .... .... ....' },
    { d: 'Ghost claps around 2 and 4 for extra swing in the backbeat.' });
  G('driving-16s', 'Driving 16ths', 2, 128, 50, 'tech', 1,
    { kick: 'X... x... X... x...', clap: B24, snare: B24, chh: 'xoxo xoxo xoxo xoxo', ride: OFF },
    { d: 'Straight, unswung and relentless: 16th hats plus an offbeat ride.' });

  /* ---------- garage & shuffle ---------- */
  G('two-step', 'Two-step', 3, 132, 64, 'garage', 1,
    { kick: 'x... .... ..x. ....', snare: B24, chh: 'o.xg o.xg o.xg o.xg', ohh: '.... .... .... ..o.', rim: '...x .... .x.. ....' },
    { d: 'Skipping two-step kick with heavy shuffle. Written for 130–134 BPM.' });
  G('speed-garage', 'Speed garage', 3, 130, 62, 'garage', 1,
    { kick: FOUR, snare: B24, clap: B24, ohh: OFF, chh: 'x..g x..g x..g x..g', rim: '.x.. ...x .x.. ..x.' },
    { d: 'Four-to-the-floor garage with shuffled hats and busy rims.' });
  G('bumpy-2step', 'Bumpy two-step', 3, 134, 66, 'garage', 2,
    { kick: 'x... .... .x.. ..x. x... .... .... ..x.', snare: '.... x... .... x... .... x... .... x..g', chh: 'o.go o.go o.go o.go', rim: '..x. .... ...x .... ..x. .... ...x .x..' },
    { d: 'Two bars of bumping kicks: never lands the same way twice.' });
  G('garage-house', 'Garage house', 3, 128, 60, 'garage', 1,
    { kick: FOUR, clap: B24, snare: '.... x..g .... x..g', chh: 'xgo. xgo. xgo. xgo.', shk: '..g. ..g. ..g. ..g.', perc: '.... ..o. .... o...' },
    { d: 'Soulful garage-house beat with a ghosted snare tail.' });
  G('shuffle-swing', 'Shuffle swing', 3, 130, 66, 'garage', 1,
    { kick: 'x... ...x ..x. ....', snare: B24, rim: '..x. .x.. ...x ..x.', chh: 'o.ox o.ox o.ox o.ox', ohh: '.... ..x. .... ..x.' },
    { d: 'Accents on the swung 16ths make the hats shuffle hard.' });

  /* ---------- afro & tribal ---------- */
  G('afro-house', 'Afro house', 4, 122, 56, 'afro', 2,
    { kick: FOUR, clap: '.... o... .... o...', perc: 'x..x ..x. x..x ..x. x..x ..x. x.x. x.x.', tom: '.... .... .... .... .... .... ..x. .x.x', shk: SHK, rim: '..x. .x.. ..x. .x..' },
    { d: 'Rolling congas in a 3-3-2 figure with a tom answer every second bar.' });
  G('tribal-toms', 'Tribal toms', 4, 124, 54, 'afro', 1,
    { kick: FOUR, tom: '...x ..x. ...x .x..', perc: '.x.. x..x .x.. x.x.', shk: OFF, clap: '.... .... .... x...' },
    { d: 'Toms and congas lock together; the clap only lands on beat 4.' });
  G('afro-tech', 'Afro tech', 4, 124, 54, 'afro', 1,
    { kick: FOUR, clap: B24, perc: 'x..x ..x. ..x. .x..', rim: '.x.. .x.. x..x ....', ohh: OFF, tom: '.... .... .... ..x.' },
    { d: 'Afro percussion over a tech-house backbone.' });
  G('three-three-two', '3-3-2 groove', 4, 120, 52, 'afro', 1,
    { kick: FOUR, perc: 'x..x ..x. x..x ..x.', rim: '..x. .... ..x. ....', shk: 'o.go o.go o.go o.go', clap: '.... o... .... o...' },
    { d: 'The tresillo pulse (3+3+2) on congas: the heartbeat of afro and latin house.' });
  G('afro-deep', 'Afro deep', 4, 118, 58, 'afro', 2,
    { kick: FOUR, rim: '..o. ..o. .o.. ..o.', perc: 'o..x ..o. o..x .o.. o..x ..o. o..o .xx.', tom: '.... .... .... .... .... .... .... o...', shk: SHK, clap: '.... .... .... o...' },
    { c: { perc: '.... ..8. .... .7.. .... ..8. .... ....' }, d: 'Hypnotic, softly played percussion. Leave room for chants and pads.' });

  /* ---------- progressive & festival ---------- */
  G('main-stage', 'Main stage drive', 5, 128, 50, 'festival', 1,
    { kick: 'X... X... X... X...', clap: '.... X... .... X...', snare: B24, ohh: OFF, chh: 'xg.g xg.g xg.g xg.g' },
    { d: 'Big, straight and loud. Stacked clap and snare on 2 and 4.' });
  G('festival-ride', 'Festival ride', 5, 128, 50, 'festival', 1,
    { kick: 'X... X... X... X...', clap: '.... X... .... X...', ride: 'o.x. o.x. o.x. o.x.', shk: SHK },
    { d: 'Ride-driven drop beat for big-room energy.' });
  G('progressive-roll', 'Progressive roll', 5, 126, 52, 'festival', 2,
    { kick: FOUR, clap: B24, ohh: OFF, shk: SHK, perc: '.... .... .... ...x .... .... ..x. ....', ride: '.... .... .... .... ..o. ..o. ..o. ..o.' },
    { d: 'The ride joins in bar 2: progressive layering inside one pattern.' });
  G('big-room', 'Big room stomp', 5, 128, 50, 'festival', 1,
    { kick: 'X... X... X... X...', clap: '.... X... .... X...', snare: '.... X... .... X...', chh: OFF },
    { d: 'Sparse and huge: leaves all the room for the lead.' });
  G('electro-bounce', 'Electro bounce', 5, 128, 52, 'festival', 1,
    { kick: FOUR, clap: B24, ohh: OFF, chh: 'x..x x..x x..x x..x', snare: '.... .... .... ...g' },
    { d: 'Choked open hats give a bouncing “tss-t” on every offbeat.' });

  /* ---------- bass house ---------- */
  G('bass-house', 'Bass house', 6, 126, 52, 'bass', 1,
    { kick: FOUR, clap: B24, snare: B24, chh: OFF, shk: '.g.g .g.g .g.g .g.g', rim: '...x .... ..x. ....' },
    { d: 'Tight closed-hat offbeats leave space for a big, gritty bassline.' });
  G('g-house', 'G-house swing', 6, 124, 58, 'bass', 1,
    { kick: FOUR, clap: B24, chh: 'o.x. o.x. o.xo o.x.', rim: '.x.. ..x. .x.. ...x', snare: '.... .... .... ..g.' },
    { d: 'Swung hats and a sneaky rim pattern.' });
  G('skip-bass', 'Skip bass', 6, 126, 54, 'bass', 2,
    { kick: 'x... x... x... x... x... x... x... x..x', clap: B24, chh: OFF, rim: '.... ...x .... .... .... ...x .... .x.x' },
    { r: { rim: '.... .... .... .... .... .... .... ...2' }, d: 'A kick pickup and a ratcheted rim at the end of bar 2.' });
  G('jackin-bass', 'Jackin’ bass', 6, 125, 56, 'bass', 1,
    { kick: FOUR, clap: '.... x..g .... x...', snare: '..g. .... ..g. ..g.', ohh: OFF, perc: '.... ...x .... x...' },
    { d: 'Ghost snares jack around a heavy offbeat bass.' });

  /* ---------- disco & filter ---------- */
  G('disco-house', 'Disco house', 7, 122, 54, 'disco', 1,
    { kick: FOUR, clap: B24, snare: B24, ohh: '..X. ..X. ..X. ..X.', chh: 'xg.g xg.g xg.g xg.g', shk: B24 },
    { d: 'Loud offbeat open hats and a tambourine-style shaker on 2 and 4.' });
  G('filter-disco', 'Filter disco', 7, 124, 56, 'disco', 2,
    { kick: FOUR, clap: B24, ohh: OFF, shk: SHK, perc: 'x... ..x. .... x.x. x... ..x. ..x. x...', tom: '.... .... .... .... .... .... .... ..xx' },
    { d: 'Made to sit under a filtered disco loop: put the DJ filter on it.' });
  G('french-touch', 'French touch', 7, 120, 56, 'disco', 1,
    { kick: FOUR, snare: B24, chh: 'oxgx oxgx oxgx oxgx', ohh: OFF },
    { d: 'Compressed, choked hats. Push the sidechain pump for that breathing feel.' });
  G('nu-disco', 'Nu-disco ride', 7, 118, 54, 'disco', 1,
    { kick: FOUR, clap: B24, ride: 'o.x. o.x. o.x. o.x.', tom: '.... .... .... .x.x', perc: '..o. .... ..o. ....' },
    { d: 'Live-feeling ride and tom pickups at a relaxed tempo.' });

  /* ---------- minimal & micro ---------- */
  G('minimal-click', 'Minimal click', 8, 126, 56, 'minimal', 1,
    { kick: FOUR, rim: '..x. .... .x.. ....', chh: '.g.g .g.g .g.g .g.g', clap: '.... .... .... x...' },
    { d: 'Very little, placed very precisely.' });
  G('micro-groove', 'Micro groove', 8, 125, 60, 'minimal', 2,
    { kick: FOUR, perc: '...o .... ..o. .o.. ...o .... ..o. o...', rim: '.o.. ..o. .... ...o .o.. ..o. ...o ....', chh: '..g. ..g. ..g. ..g.', clap: '.... o... .... .... .... o... .... ....' },
    { c: { rim: '.... ..6. .... .... .... ..6. .... ....' }, d: 'Tiny percussive details that shift between the two bars.' });
  G('swung-minimal', 'Swung minimal', 8, 124, 64, 'minimal', 1,
    { kick: 'x... x... x... x.g.', clap: '.... .... .... x...', chh: 'g.o. g.o. g.o. g.ox', rim: '...x .... .x.. ....' },
    { d: 'Deep swing, one clap per bar and a ghost kick.' });
  G('dub-minimal', 'Dub minimal', 8, 122, 58, 'minimal', 1,
    { kick: FOUR, rim: '.... ..x. .... ....', chh: '..g. ..g. ..g. ..g.', snare: '.... .... .... ..g.', shk: 'g.g. g.g. g.g. g.g.' },
    { d: 'One rimshot per bar: send it to the delay and let it echo.' });

  /* ---------- melodic & organic ---------- */
  G('melodic-house', 'Melodic house', 9, 122, 54, 'deep', 1,
    { kick: FOUR, clap: '.... o... .... o...', ohh: '..o. ..o. ..o. ..o.', shk: SHK, perc: '.... .... .... ..g.' },
    { d: 'Gentle and steady, so chords and arps can carry the emotion.' });
  G('organic-downtempo', 'Organic groove', 9, 116, 56, 'afro', 1,
    { kick: FOUR, rim: '.... o... .... o..g', perc: 'o.go ..o. o.go ..o.', shk: '.g.g .g.g .g.g .g.g' },
    { d: 'Hand-played feel: rim backbeat and soft congas.' });
  G('indie-dance', 'Indie dance', 9, 118, 52, 'disco', 1,
    { kick: FOUR, snare: B24, chh: 'x.x. x.x. x.x. x.x.', tom: '.... .... .... .x.x' },
    { d: 'Straight 8th hats, a dry snare and tom pickups.' });
  G('peak-melodic', 'Peak melodic', 9, 124, 52, 'deep', 2,
    { kick: FOUR, clap: B24, ride: OFF, chh: '.g.g .g.g .g.g .g.g', tom: '.... .... .... .... .... .... .... .x.x' },
    { d: 'Ride-led drive for the big melodic moment.' });

  /* ---------- breaks & broken ---------- */
  G('breakbeat-house', 'Breakbeat house', 10, 128, 54, 'raw', 1,
    { kick: 'x... ...x ..x. ....', snare: '.... x..g .g.. x...', chh: 'x.x. x.x. x.x. x.x.' },
    { d: 'A broken kick and ghosted snare instead of four to the floor.' });
  G('broken-beat', 'Broken beat', 10, 124, 58, 'raw', 2,
    { kick: 'x... ..x. ...x .... x... .... ..x. ..x.', snare: '.... x... .... x... .... x... .g.. x...', chh: 'o.g. o.g. o.g. o.g.', rim: '..x. .... .... .x.. ..x. .... .x.. ....' },
    { d: 'Two bars of broken kicks and rimshots with a jazzy snare.' });
  G('half-time', 'Half-time house', 10, 124, 54, 'raw', 1,
    { kick: 'x... .... ..x. ....', clap: '.... .... x... ....', chh: OFF },
    { d: 'Clap on beat 3 halves the feel. Good for a mid-track switch-up.' });

  /* ---------- breakdowns (no kick) ---------- */
  G('breakdown-hats', 'Breakdown hats', 11, 124, 54, 'club', 1,
    { ohh: OFF, shk: SHK, clap: '.... .... .... o...' },
    { d: 'No kick: keeps the energy moving underneath a breakdown.' });
  G('kickless', 'Kickless groove', 11, 124, 56, 'club', 1,
    { clap: B24, ohh: OFF, chh: '.g.. .g.. .g.. .g..', perc: '.... ..o. .... o...', rim: '...o .... ..o. ....' },
    { d: 'The full groove minus the kick, for the bars before the drop.' });
  G('breakdown-ride', 'Breakdown ride', 11, 124, 52, 'club', 1,
    { ride: 'o.x. o.x. o.x. o.x.', clap: '.... .... .... o...', shk: '.g.g .g.g .g.g .g.g' },
    { d: 'A ride and shaker bed with a single clap.' });
  G('soft-pulse', 'Soft pulse', 11, 124, 54, 'deep', 1,
    { kick: 'o... o... o... o...', shk: '..g. ..g. ..g. ..g.' },
    { d: 'A quiet kick pulse for intros and filtered sections.' });

  /* ---------- fills & builds ---------- */
  G('snare-roll-1', 'Short snare roll', 12, 126, 50, 'club', 1,
    { kick: 'x... x... x... ....', snare: 'o.o. o.o. xxxx XXXX' },
    { r: { snare: '.... .... .... ..22' }, d: 'Eighths into sixteenths into a ratcheted finish. Put it in the bar before a drop.' });
  G('snare-build-2', 'Snare build', 12, 126, 50, 'club', 2,
    { kick: 'x... x... x... x... x... x... x... ....', snare: 'o... o... o... o... o.o. o.o. xxxx XXXX' },
    { r: { snare: '.... .... .... .... .... .... .... ..22' }, d: 'Quarters, then eighths, then sixteenths over two bars.' });
  G('snare-build-4', 'Long snare build', 12, 126, 50, 'club', 4,
    {
      kick: 'x... x... x... x... x... x... x... x... x... x... x... x... x... x... x... ....',
      snare: 'o... o... o... o... o.o. o.o. o.o. o.o. oooo oooo xxxx xxxx xxxx xxxx XXXX XXXX',
      chh: '.... .... .... .... .... .... .... .... gggg gggg oooo oooo xxxx xxxx XXXX XXXX'
    },
    { r: { snare: '.... .... .... .... .... .... .... .... .... .... .... .... .... .... 2222 2244' }, d: 'A full four-bar riser: the snare doubles its speed every bar.' });
  G('clap-build-4', 'Long clap build', 12, 126, 50, 'club', 4,
    {
      kick: 'x... x... x... x... x... x... x... x... x... x... x... x... x... x... x... ....',
      clap: 'x... x... x... x... x.x. x.x. x.x. x.x. xxxx xxxx xxxx xxxx xxxx xxxx XXXX XXXX'
    },
    { r: { clap: '.... .... .... .... .... .... .... .... .... .... .... .... .... .... 2222 2222' }, d: 'The same build with claps, for a brighter, wider riser.' });
  G('drop-gap', 'Drop gap', 12, 126, 50, 'club', 1,
    { kick: 'x... x... x... ....', clap: '.... x... .... ....', ohh: '..x. ..x. .... ....', snare: '.... .... .... ...X' },
    { d: 'Everything stops on beat 4, with one snare pickup into the drop.' });
  G('tom-fill', 'Tom fill', 12, 124, 54, 'club', 1,
    { kick: 'x... x... x... ....', clap: '.... x... .... ....', ohh: '..x. ..x. .... ....', perc: '.... .... x.x. ....', tom: '.... .... .... x.xx' },
    { d: 'Congas hand over to toms across the last two beats.' });
  G('stutter-clap', 'Stutter clap', 12, 126, 52, 'club', 1,
    { kick: FOUR, clap: '.... x... .... xxxx', ohh: '..x. ..x. ..x. ....' },
    { r: { clap: '.... .... .... .234' }, d: 'The last beat stutters faster and faster.' });
  G('hat-riser', 'Hat riser', 12, 126, 52, 'club', 1,
    { kick: FOUR, clap: B24, chh: 'g.g. o.o. xxxx XXXX' },
    { r: { chh: '.... .... .... 2234' }, d: 'Closed hats rise in speed and volume through the bar.' });
  G('turnaround', 'Turnaround', 12, 124, 54, 'club', 2,
    {
      kick: 'x... x... x... x... x... x... x... ....', clap: '.... x... .... x... .... x... .... ....',
      ohh: '..x. ..x. ..x. ..x. ..x. ..x. ..x. ....', chh: '.g.. .g.. .g.. .g.. .g.. .g.. .g.. ....',
      snare: '.... .... .... .... .... .... ..g. xx..', tom: '.... .... .... .... .... .... .... ..xx'
    },
    { d: 'One bar of groove, then a snare and tom turnaround to end a phrase.' });
  G('conga-fill', 'Conga fill', 12, 124, 56, 'afro', 1,
    { kick: FOUR, clap: B24, perc: '.... .... x.xx .xx.', tom: '.... .... .... x..x' },
    { d: 'A quick conga run with tom accents.' });
  G('ride-swell', 'Ride swell', 12, 126, 50, 'club', 2,
    { kick: 'x... x... x... x... x... x... x... ....', ride: 'g.g. g.g. o.o. o.o. xxxx xxxx XXXX XXXX' },
    { d: 'Two bars of ride getting busier and louder.' });
  G('rim-roll', 'Rim roll', 12, 126, 54, 'club', 1,
    { kick: FOUR, clap: B24, rim: '.... .... .... xxxx' },
    { r: { rim: '.... .... .... 2233' }, d: 'A short, tight rimshot roll on the last beat.' });

  const VEL = { '.': 0, '-': 0, g: 38, o: 70, x: 100, X: 124 };
  const strip = (s) => String(s || '').replace(/[\s|]/g, '');
  /* expand a row to n steps: a shorter row repeats */
  function fill(row, n) {
    const s = strip(row);
    if (!s.length) return '';
    let out = '';
    while (out.length < n) out += s;
    return out.slice(0, n);
  }

  /* a groove as a fresh drum pattern */
  HS.grooveToPattern = function (g) {
    const pat = HS.emptyDrum(g.len);
    for (const id of Object.keys(g.v)) {
      const L = pat.d[id];
      if (!L) continue;
      const row = fill(g.v[id], g.len);
      for (let i = 0; i < g.len; i++) L.v[i] = VEL[row[i]] != null ? VEL[row[i]] : 100;
      const c = g.c && g.c[id] ? fill(g.c[id], g.len) : '', r = g.r && g.r[id] ? fill(g.r[id], g.len) : '';
      for (let i = 0; i < g.len; i++) {
        if (!L.v[i]) continue;
        const cd = /\d/.test(c[i]) ? +c[i] : 0, rd = /\d/.test(r[i]) ? +r[i] : 1;
        L.p[i] = cd ? cd * 10 : 100;
        L.r[i] = Math.max(1, Math.min(4, rd));
      }
    }
    return pat;
  };
  HS.findGroove = (id) => list.find((g) => g.id === String(id || '').toLowerCase());
  HS.GROOVES = list;
  HS.GROOVE_GROUPS = GROUPS;
})();
