import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 80;
export const SEARCH_DEFAULT_PER_TYPE = 5;
export const SEARCH_MAX_PER_TYPE = 10;

/** Query for GET /api/v1/search. Every property is declared (whitelist + forbidNonWhitelisted). */
export class GlobalSearchQueryDto {
  @ApiPropertyOptional({
    description: 'Search text (2-80 characters, matched literally)',
    minLength: SEARCH_MIN_LENGTH,
    maxLength: SEARCH_MAX_LENGTH,
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value,
  )
  @IsString()
  @MinLength(SEARCH_MIN_LENGTH)
  @MaxLength(SEARCH_MAX_LENGTH)
  q!: string;

  @ApiPropertyOptional({
    description: 'Maximum results per result type (1-10, default 5)',
    minimum: 1,
    maximum: SEARCH_MAX_PER_TYPE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SEARCH_MAX_PER_TYPE)
  limit?: number;
}
