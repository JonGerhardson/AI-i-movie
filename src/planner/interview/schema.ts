import type { ProjectBrief, TaxonomyField } from '../../common/types.js';

export interface ValidationError {
  field: string;
  message: string;
}

export const PLATFORM_PRESETS: Record<string, { aspect_ratio: string; output_preset: string }> = {
  youtube: { aspect_ratio: '16:9', output_preset: 'h264_1080p' },
  instagram_reels: { aspect_ratio: '9:16', output_preset: 'h264_1080p_vertical' },
  tiktok: { aspect_ratio: '9:16', output_preset: 'h264_1080p_vertical' },
  broadcast: { aspect_ratio: '16:9', output_preset: 'prores_1080p' },
};

export function validateProjectBrief(input: Partial<ProjectBrief>): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!input.project_type || input.project_type.trim() === '') {
    errors.push({ field: 'project_type', message: 'Project type is required' });
  }
  if (!input.target_duration || input.target_duration.trim() === '') {
    errors.push({ field: 'target_duration', message: 'Target duration is required' });
  }
  if (!input.output_platform || input.output_platform.trim() === '') {
    errors.push({ field: 'output_platform', message: 'Output platform is required' });
  }
  if (!input.creative_brief || input.creative_brief.trim() === '') {
    errors.push({ field: 'creative_brief', message: 'Creative brief is required' });
  }
  if (!input.taxonomy || !input.taxonomy.fields || input.taxonomy.fields.length === 0) {
    errors.push({ field: 'taxonomy', message: 'At least one taxonomy field is required' });
  } else {
    for (const f of input.taxonomy.fields) {
      errors.push(...validateTaxonomyField(f));
    }
  }

  return errors;
}

export function validateTaxonomyField(field: TaxonomyField): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!field.name || field.name.trim() === '') {
    errors.push({ field: `taxonomy.field`, message: 'Taxonomy field name is required' });
  }
  if (field.type === 'enum' && (!field.values || field.values.length === 0)) {
    errors.push({ field: `taxonomy.${field.name}`, message: `Enum field "${field.name}" must have at least one value` });
  }
  return errors;
}

export function isCompleteBrief(input: Partial<ProjectBrief>): input is ProjectBrief {
  return validateProjectBrief(input).length === 0;
}
