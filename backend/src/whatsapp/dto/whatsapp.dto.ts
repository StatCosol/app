import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SetWhatsAppClientDto {
  @IsBoolean()
  enabled!: boolean;
}

export class SetWhatsAppPreferenceDto {
  @IsBoolean()
  optedIn!: boolean;
}

export const DELIVERY_STATUSES = [
  'SENDING',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
] as const;

export class WhatsAppDeliveryQueryDto {
  @IsOptional()
  @IsIn(DELIVERY_STATUSES as unknown as string[])
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  alertType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class WhatsAppClientQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
