import type { ProjectBrief, TaxonomyField } from '../../common/types.js';
import { validateProjectBrief, isCompleteBrief, type ValidationError } from './schema.js';

export class BriefBuilder {
  private data: Partial<ProjectBrief> = { taxonomy: { fields: [] } };

  setProjectType(type: string): this {
    this.data.project_type = type;
    return this;
  }

  setTargetDuration(duration: string): this {
    this.data.target_duration = duration;
    return this;
  }

  setOutputPlatform(platform: string): this {
    this.data.output_platform = platform;
    return this;
  }

  setCreativeBrief(brief: string): this {
    this.data.creative_brief = brief;
    return this;
  }

  setAudioDirection(direction: string): this {
    this.data.audio_direction = direction;
    return this;
  }

  setCaptionRequirements(requirements: string): this {
    this.data.caption_requirements = requirements;
    return this;
  }

  setMustInclude(items: string[]): this {
    this.data.must_include = items;
    return this;
  }

  setMustExclude(items: string[]): this {
    this.data.must_exclude = items;
    return this;
  }

  addTaxonomyField(field: TaxonomyField): this {
    this.data.taxonomy!.fields.push(field);
    return this;
  }

  getMissingFields(): string[] {
    const missing: string[] = [];
    if (!this.data.project_type) missing.push('project_type');
    if (!this.data.target_duration) missing.push('target_duration');
    if (!this.data.output_platform) missing.push('output_platform');
    if (!this.data.creative_brief) missing.push('creative_brief');
    if (!this.data.taxonomy?.fields.length) missing.push('taxonomy');
    return missing;
  }

  validate(): ValidationError[] {
    return validateProjectBrief(this.data);
  }

  isComplete(): boolean {
    return isCompleteBrief(this.data);
  }

  build(): ProjectBrief {
    if (!isCompleteBrief(this.data)) {
      throw new Error(`Brief is incomplete. Missing: ${this.getMissingFields().join(', ')}`);
    }
    return { ...this.data } as ProjectBrief;
  }

  static fromExisting(brief: ProjectBrief): BriefBuilder {
    const builder = new BriefBuilder();
    builder.data = { ...brief, taxonomy: { fields: [...brief.taxonomy.fields] } };
    return builder;
  }
}
