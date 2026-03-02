import { join, resolve } from 'node:path';
import { resumeSession } from './planner/session/recovery.js';
import { DEFAULT_CONFIG } from './common/types.js';
import { createEmptyEDL } from './planner/edl/edl.js';
import { buildCutFromScene, appendCut, setTransition } from './planner/edl/authoring.js';
import { generateWorkOrders, executeAllWorkOrders } from './planner/edl/delegation.js';
import { assembleFinalOutput } from './planner/edl/assembly.js';

async function runMashup() {
    console.log('1. Resuming Session');
    const { handle: proj, status } = await resumeSession();
    console.log(`Resumed project ${status.project.name}, with ${status.scene_count} scenes computed.`);

    // Get all scenes from the database
    const scenesRows = proj.db.prepare('SELECT scene_id, source_id, duration_seconds FROM scenes').all() as any[];

    // Group by source
    const sourceGroups = new Map<string, string[]>();
    for (const s of scenesRows) {
        if (s.duration_seconds < 2) continue; // skip too short
        const lst = sourceGroups.get(s.source_id) || [];
        lst.push(s.scene_id);
        sourceGroups.set(s.source_id, lst);
    }

    const sources = Array.from(sourceGroups.keys());
    console.log(`Sources found: ${sources.join(', ')}`);

    if (sources.length < 3) {
        console.log('Not enough sources. Expected 3.');
        return;
    }

    const brief = {
        project_type: 'Music Video Mashup',
        target_duration: '00:01:00.000',
        output_platform: 'youtube',
        creative_brief: 'A mashup of Rick Astley and skateboarding footage.',
        taxonomy: { fields: [] },
    };

    let edl = createEmptyEDL(brief);

    function hhmmss(sec: number) {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
    }

    const astleySrc = sources[2];
    const krSrc = sources[0];
    const chSrc = sources[1];

    const astleyFile = proj.db.prepare('SELECT filename FROM sources WHERE source_id = ?').get(astleySrc) as any;

    const cutsDef = [
        { src: astleySrc, dur: 4 },  // 0:00 - 0:04: Astley intro establishing shot
        { src: krSrc, dur: 6 },      // 0:04 - 0:10: Skate intro build part 1
        { src: chSrc, dur: 8 },      // 0:10 - 0:18: Skate intro build part 2
        { src: astleySrc, dur: 4 },  // 0:18 - 0:22: Astley verse 1 start ("We're no strangers to love")
        { src: krSrc, dur: 7 },      // 0:22 - 0:29: Skate verse action
        { src: chSrc, dur: 6 },      // 0:29 - 0:35: Skate verse action continued
        { src: astleySrc, dur: 8 },  // 0:35 - 0:43: Astley pre-chorus ("I just wanna tell you how I'm feeling")
        { src: krSrc, dur: 5 },      // 0:43 - 0:48: Skate chorus hit trick 1
        { src: chSrc, dur: 4 },      // 0:48 - 0:52: Skate chorus hit trick 2
        { src: astleySrc, dur: 5 },  // 0:52 - 0:57: Astley iconic chorus dance
        { src: krSrc, dur: 5 },      // 0:57 - 1:02: Final skate ending
    ];

    let currentTime = 0;
    // Skip to the good parts of the raw skate footage
    let krTime = 15;
    let chTime = 45;

    for (let i = 0; i < cutsDef.length; i++) {
        const def = cutsDef[i];
        let startSec = 0;
        if (def.src === astleySrc) {
            startSec = currentTime;
        } else if (def.src === krSrc) {
            startSec = krTime;
            krTime += def.dur;
        } else if (def.src === chSrc) {
            startSec = chTime;
            chTime += def.dur;
        }

        const cut = {
            id: `cut_${i}`,
            source_id: def.src,
            scene_id: `manual_scene_${i}`,
            start: hhmmss(startSec),
            end: hhmmss(startSec + def.dur),
            label: `Cut ${i}`,
            taxonomy_snapshot: {},
            transcript_excerpt: null,
            intent: { intent_class: 'INTENT_STYLISTIC' as const },
            effects: def.src === astleySrc ? [{ type: 'volume', level: 0 }] : [],
            transition_in: null,
            transition_out: null,
        };
        edl.sequence.push(cut);
        currentTime += def.dur;
    }

    edl.audio.music_track = join(process.cwd(), astleyFile.filename);
    edl.audio.mix_strategy = 'music_bed';

    console.log('2. Generating Work Orders');
    const orders = generateWorkOrders(edl, proj.path, proj.db);
    console.log(orders);

    console.log('3. Executing Orders');
    const adapter = {} as any;
    const executionResponses = await executeAllWorkOrders(orders, adapter, DEFAULT_CONFIG);

    console.log('Execution Responses:', JSON.stringify(executionResponses, null, 2));

    console.log('4. Assembling Final Output');
    try {
        const finalOutput = await assembleFinalOutput(edl, executionResponses, proj.path);
        console.log(`Success! Mashup completed at: ${finalOutput}`);
    } catch (e) {
        console.error(e);
    }
}

runMashup().catch(console.error);
