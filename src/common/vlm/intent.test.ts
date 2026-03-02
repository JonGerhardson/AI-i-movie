import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseVLMOutput, validateIntentKeywords, parseAndValidate } from './intent.js';

describe('parseVLMOutput', () => {
  it('parses fenced JSON blocks', () => {
    const content = `Here is my plan:

\`\`\`json
{"intent_class": "INTENT_CENTER", "rationale": "Center the subject"}
\`\`\`

\`\`\`json
{"execution_tier": "structured", "timeline": [{"file": "/tmp/test.mp4", "start": "00:00:00", "end": "00:00:05"}], "output_preset": "h264_high"}
\`\`\``;

    const result = parseVLMOutput(content);
    assert.equal(result.intent.intent_class, 'INTENT_CENTER');
    assert.equal(result.intent.rationale, 'Center the subject');
    assert.equal(result.execution.execution_tier, 'structured');
  });

  it('parses raw_cli execution', () => {
    const content = `\`\`\`json
{"intent_class": "INTENT_STYLISTIC", "rationale": "Custom effect"}
\`\`\`
\`\`\`json
{"execution_tier": "raw_cli", "commands": ["ffmpeg -i input.mp4 -vf geq=r='r(X,Y)*1.2' -y /tmp/agent_renders/out.mp4"]}
\`\`\``;

    const result = parseVLMOutput(content);
    assert.equal(result.intent.intent_class, 'INTENT_STYLISTIC');
    assert.equal(result.execution.execution_tier, 'raw_cli');
    assert.equal((result.execution as { commands: string[] }).commands.length, 1);
  });

  it('throws on missing intent block', () => {
    const content = `\`\`\`json
{"execution_tier": "structured", "timeline": []}
\`\`\``;

    assert.throws(() => parseVLMOutput(content), /Expected at least 2 JSON blocks/);
  });

  it('throws on invalid intent_class', () => {
    const content = `\`\`\`json
{"intent_class": "INTENT_INVALID", "rationale": "test"}
\`\`\`
\`\`\`json
{"execution_tier": "structured", "timeline": []}
\`\`\``;

    assert.throws(() => parseVLMOutput(content), /Invalid intent_class/);
  });

  it('throws on missing execution block', () => {
    const content = `\`\`\`json
{"intent_class": "INTENT_CENTER", "rationale": "test"}
\`\`\``;

    assert.throws(() => parseVLMOutput(content), /Expected at least 2 JSON blocks/);
  });
});

describe('validateIntentKeywords', () => {
  it('flags center keyword with non-CENTER intent', () => {
    const result = validateIntentKeywords('center the subject', 'INTENT_THIRDS');
    assert.ok(result);
    assert.match(result, /centering language/);
  });

  it('flags "middle" keyword with non-CENTER intent', () => {
    const result = validateIntentKeywords('put it in the middle', 'INTENT_STYLISTIC');
    assert.ok(result);
    assert.match(result, /centering language/);
  });

  it('passes center keyword with CENTER intent', () => {
    const result = validateIntentKeywords('center the face', 'INTENT_CENTER');
    assert.equal(result, undefined);
  });

  it('flags rule of thirds with non-THIRDS intent', () => {
    const result = validateIntentKeywords('use rule of thirds', 'INTENT_CENTER');
    assert.ok(result);
    assert.match(result, /rule of thirds/);
  });

  it('flags geometric keywords with STYLISTIC intent', () => {
    const result = validateIntentKeywords('crop this for instagram', 'INTENT_STYLISTIC');
    assert.ok(result);
    assert.match(result, /geometric language/);
  });

  it('flags geometric intent with no keywords', () => {
    const result = validateIntentKeywords('make it look cool', 'INTENT_CENTER');
    assert.ok(result);
    assert.match(result, /No geometric keywords/);
  });

  it('passes stylistic intent with no geometric keywords', () => {
    const result = validateIntentKeywords('add a vignette effect', 'INTENT_STYLISTIC');
    assert.equal(result, undefined);
  });
});

describe('parseAndValidate', () => {
  it('returns contradiction when keywords mismatch', () => {
    const content = `\`\`\`json
{"intent_class": "INTENT_THIRDS", "rationale": "thirds composition"}
\`\`\`
\`\`\`json
{"execution_tier": "structured", "timeline": [{"file": "/tmp/test.mp4", "start": "0", "end": "5"}]}
\`\`\``;

    const result = parseAndValidate(content, 'center the subject in the frame');
    assert.ok(result.contradiction);
    assert.match(result.contradiction, /centering language/);
  });

  it('returns no contradiction when keywords match', () => {
    const content = `\`\`\`json
{"intent_class": "INTENT_CENTER", "rationale": "center composition"}
\`\`\`
\`\`\`json
{"execution_tier": "structured", "timeline": [{"file": "/tmp/test.mp4", "start": "0", "end": "5"}]}
\`\`\``;

    const result = parseAndValidate(content, 'center the subject');
    assert.equal(result.contradiction, undefined);
  });
});
