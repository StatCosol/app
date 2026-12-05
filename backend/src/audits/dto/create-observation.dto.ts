import {
  IsArray,
  ArrayNotEmpty,
  ArrayMaxSize,
  ArrayUnique,
  IsUUID,
  IsString,
  MinLength,
  MaxLength,
  IsNotEmpty,
  IsOptional,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { OmitType } from '@nestjs/swagger';
import { UpdateObservationDto } from './update-observation.dto';

export class CreateObservationDto extends OmitType(UpdateObservationDto, [
  'status',
  'observation',
] as const) {
  declare evidenceFilePaths?: string[];

  @IsUUID()
  auditId: string;

  /** Checklist point of the same audit that this finding is raised from. */
  @IsUUID()
  @IsOptional()
  checklistItemId?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  observation: string;
}

export class ObservationsFromPointsDto {
  /** Checklist points of the audit to raise one observation each for. */
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  checklistItemIds: string[];
}

export class ObservationReasonDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  remarks: string;
}
