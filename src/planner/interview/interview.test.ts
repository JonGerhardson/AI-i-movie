import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateProjectBrief, validateTaxonomyField, isCompleteBrief, PLATFORM_PRESETS } from './schema.js';
import { BriefBuilder } from './builder.js';
import type { ProjectBrief, TaxonomyField } from '../../common/types.js';

describe('Interview Schema Validation', () => {
  it('should report all missing fields on empty input', () => {
    const errors = validateProjectBrief({});
    assert.ok(errors.length >= 5);
    const fields = errors.map(e => e.field);
    assert.ok(fields.includes('project_type'));
    assert.ok(fields.includes('taxonomy'));
  });

  it('should validate a complete brief with no errors', () => {
    const brief: ProjectBrief = {
      project_type: 'skate_video',
      target_duration: '00:03:00.000',
      output_platform: 'youtube',
      creative_brief: 'Energetic edit',
      taxonomy: { fields: [{ name: 'trick', type: 'free_text', required: true }] },
    };
    assert.deepEqual(validateProjectBrief(brief), []);
    assert.ok(isCompleteBrief(brief));
  });

  it('should reject enum field without values', () => {
    const field: TaxonomyField = { name: 'trick', type: 'enum', values: [], required: true };
    const errors = validateTaxonomyField(field);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].message.includes('at least one value'));
  });

  it('should have platform presets', () => {
    assert.ok(PLATFORM_PRESETS.youtube);
    assert.equal(PLATFORM_PRESETS.instagram_reels.aspect_ratio, '9:16');
  });
});

describe('BriefBuilder', () => {
  it('should accumulate fields and report missing', () => {
    const builder = new BriefBuilder();
    assert.ok(builder.getMissingFields().includes('project_type'));

    builder.setProjectType('vlog');
    assert.ok(!builder.getMissingFields().includes('project_type'));
    assert.ok(builder.getMissingFields().includes('target_duration'));
  });

  it('should build a complete brief', () => {
    const brief = new BriefBuilder()
      .setProjectType('skate_video')
      .setTargetDuration('00:03:00.000')
      .setOutputPlatform('youtube')
      .setCreativeBrief('Energetic edit')
      .addTaxonomyField({ name: 'trick', type: 'free_text', required: true })
      .build();

    assert.equal(brief.project_type, 'skate_video');
    assert.equal(brief.taxonomy.fields.length, 1);
  });

  it('should throw on incomplete build', () => {
    const builder = new BriefBuilder().setProjectType('vlog');
    assert.throws(() => builder.build(), /incomplete/i);
  });

  it('should round-trip from existing brief', () => {
    const original: ProjectBrief = {
      project_type: 'vlog',
      target_duration: '00:05:00.000',
      output_platform: 'tiktok',
      creative_brief: 'Fun vlog',
      taxonomy: { fields: [{ name: 'mood', type: 'free_text', required: false }] },
    };

    const builder = BriefBuilder.fromExisting(original);
    assert.ok(builder.isComplete());
    const rebuilt = builder.setCreativeBrief('Updated brief').build();
    assert.equal(rebuilt.creative_brief, 'Updated brief');
    assert.equal(rebuilt.project_type, 'vlog');
  });
});
