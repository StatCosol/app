/**
 * FaceDesk V2 request DTOs.
 *
 * The global ValidationPipe runs with whitelist + forbidNonWhitelisted, so
 * every property MUST carry a class-validator decorator or the request is
 * rejected. Frames are validated element-by-element via @ValidateNested.
 *
 * Frame model: the kiosk captures 10-15 frames and sends them either as
 * device-computed embeddings (works offline) or as base64 photos (server
 * embeds via face-svc), plus optional device quality/liveness.
 */
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class RegisterFaceDeskDeviceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  installToken: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  androidId: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}

export class FaceFrameDto {
  @IsOptional()
  @IsString()
  embeddingB64?: string;

  @IsOptional()
  @IsString()
  photoB64?: string;

  @IsOptional()
  @IsString()
  embeddingModel?: string;

  @IsOptional()
  @IsNumber()
  qualityScore?: number;

  @IsOptional()
  @IsNumber()
  livenessScore?: number;

  @IsOptional()
  @IsIn(['FRONT', 'LEFT', 'RIGHT', 'EXPRESSION', 'LIVENESS'])
  sampleType?: 'FRONT' | 'LEFT' | 'RIGHT' | 'EXPRESSION' | 'LIVENESS';
}

export class SaveEnrollmentDto {
  @IsString()
  employeeId: string;

  /** EMPLOYEE (default) or CONTRACTOR — which roster employeeId belongs to. */
  @IsOptional()
  @IsIn(['EMPLOYEE', 'CONTRACTOR'])
  subjectType?: 'EMPLOYEE' | 'CONTRACTOR';

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FaceFrameDto)
  frames: FaceFrameDto[];

  @IsOptional()
  @IsString()
  photoB64?: string;

  @IsOptional()
  @IsBoolean()
  livenessPassed?: boolean;

  @IsOptional()
  @IsBoolean()
  consentGiven?: boolean;
}

export class ValidateQualityDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FaceFrameDto)
  frames: FaceFrameDto[];
}

export class CheckDuplicateDto {
  @IsString()
  employeeId: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FaceFrameDto)
  frames: FaceFrameDto[];
}

export class MarkAttendanceDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FaceFrameDto)
  frames: FaceFrameDto[];

  /** PIN_THEN_FACE: the employee code the person entered on the kiosk. */
  @IsOptional()
  @IsString()
  employeeCode?: string;

  /** PIN_THEN_FACE: the attendance PIN the person entered on the kiosk. */
  @IsOptional()
  @IsString()
  pin?: string;

  @IsOptional()
  @IsString()
  photoB64?: string;

  @IsOptional()
  @IsBoolean()
  livenessPassed?: boolean;

  @IsOptional()
  @IsString()
  offlineRef?: string;

  @IsOptional()
  @IsString()
  punchTime?: string;

  @IsOptional()
  @IsNumber()
  captureLat?: number;

  @IsOptional()
  @IsNumber()
  captureLng?: number;

  /** Kiosk telemetry — reported on each punch for ops monitoring. */
  @IsOptional()
  @IsString()
  appVersion?: string;

  @IsOptional()
  @IsNumber()
  offlineQueueDepth?: number;
}

export class OfflineSyncDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MarkAttendanceDto)
  punches: MarkAttendanceDto[];

  @IsOptional()
  @IsString()
  appVersion?: string;

  @IsOptional()
  @IsNumber()
  offlineQueueDepth?: number;
}

export class ReviewActionDto {
  @IsIn(['APPROVE', 'REJECT', 'REASSIGN', 'FALSE_ALERT'])
  action: 'APPROVE' | 'REJECT' | 'REASSIGN' | 'FALSE_ALERT';

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  reassignEmployeeId?: string;
}

export class DuplicateActionDto {
  @IsIn(['APPROVE', 'REJECT', 'FALSE_ALERT'])
  action: 'APPROVE' | 'REJECT' | 'FALSE_ALERT';

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class DayReviewActionDto {
  @IsString()
  employeeId: string;

  /** IST business day, YYYY-MM-DD. */
  @IsString()
  workDate: string;

  /** FULL_DAY → 1.0, HALF_DAY → 0.5, REJECT → 0 (absent). */
  @IsIn(['FULL_DAY', 'HALF_DAY', 'REJECT'])
  action: 'FULL_DAY' | 'HALF_DAY' | 'REJECT';

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class ManualCorrectionDto {
  @IsString()
  employeeId: string;

  @IsIn(['ADD', 'EDIT', 'DELETE'])
  correctionType: 'ADD' | 'EDIT' | 'DELETE';

  @IsOptional()
  @IsString()
  attendanceId?: string;

  @IsOptional()
  @IsString()
  newPunchTime?: string;

  @IsOptional()
  @IsIn(['IN', 'OUT'])
  newPunchType?: 'IN' | 'OUT';

  @IsOptional()
  @IsString()
  reason?: string;
}

export class CreateEnrollTicketDto {
  @IsString()
  employeeId: string;

  @IsString()
  deviceId: string;

  /** EMPLOYEE (default) or CONTRACTOR — which roster employeeId belongs to. */
  @IsOptional()
  @IsIn(['EMPLOYEE', 'CONTRACTOR'])
  subjectType?: 'EMPLOYEE' | 'CONTRACTOR';
}

/**
 * Per-client kiosk capture thresholds.
 *
 * Every field optional: set one and inherit the rest. Ranges are enforced here
 * so a bad value is a 400 the operator can see, rather than silently ignored on
 * read — resolveCaptureTuning still falls back defensively, but a typo should
 * be reported, not swallowed. Bounds mirror RANGES in facedesk-capture-tuning.
 */
export class CaptureTuningDto {
  @IsOptional()
  @IsNumber()
  @Min(0.05)
  @Max(0.6)
  minFaceSizeAttendance?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.05)
  @Max(0.6)
  minFaceSizeEnrollment?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(200)
  minSharpnessAttendance?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(200)
  minSharpnessEnrollment?: number;

  // 0 means "gate off", the current default, so unlike the sharpness floors a
  // zero here is legitimate rather than a typo that would accept anything.
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  minBlurAttendance?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  minBlurEnrollment?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(200)
  minLuminance?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(60)
  maxPitchDeg?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(60)
  maxYawDeg?: number;

  @IsOptional()
  @IsNumber()
  @Min(2000)
  @Max(120000)
  postPunchHoldMs?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.2)
  faceEdgeMargin?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.5)
  maxFaceOffsetX?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.5)
  maxFaceOffsetY?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(0.95)
  blinkAbsThreshold?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.05)
  @Max(0.9)
  blinkDropDelta?: number;

  @IsOptional()
  @IsNumber()
  @Min(320)
  @Max(3840)
  analysisWidth?: number;

  @IsOptional()
  @IsNumber()
  @Min(240)
  @Max(2160)
  analysisHeight?: number;
}

export class UpdateSettingsDto {
  /**
   * Capture thresholds for this client's kiosks. Without this the value could
   * not be set at all: the global ValidationPipe runs forbidNonWhitelisted, so
   * an undeclared property is a 400.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => CaptureTuningDto)
  captureTuning?: CaptureTuningDto;

  /**
   * FACE_ONLY removes the PIN and identifies 1:N. It requires Azure
   * identification and a populated face list for the client — see
   * FaceDeskAzureFaceService.identifyForAttendance.
   */
  @IsOptional()
  @IsIn(['PIN_THEN_FACE', 'FACE_ONLY', 'FACE_THEN_BIOMETRIC', 'BIOMETRIC_ONLY'])
  identificationMode?:
    | 'PIN_THEN_FACE'
    | 'FACE_ONLY'
    | 'FACE_THEN_BIOMETRIC'
    | 'BIOMETRIC_ONLY';

  @IsOptional()
  @IsNumber()
  faceMatchConfidence?: number;

  @IsOptional()
  @IsNumber()
  faceRetryConfidence?: number;

  @IsOptional()
  @IsNumber()
  duplicateThreshold?: number;

  @IsOptional()
  @IsNumber()
  minFaceSamples?: number;

  @IsOptional()
  @IsNumber()
  frameCaptureCount?: number;

  @IsOptional()
  @IsBoolean()
  livenessRequired?: boolean;

  @IsOptional()
  @IsBoolean()
  offlineSyncEnabled?: boolean;

  /** HH:MM (24h) late-coming threshold for reports. */
  @IsOptional()
  @IsString()
  shiftStartTime?: string | null;

  /** HH:MM (24h) early-going threshold for reports. */
  @IsOptional()
  @IsString()
  shiftEndTime?: string | null;
}

export class SetAttendancePinDto {
  /** Target employee by id… */
  @IsOptional()
  @IsString()
  employeeId?: string;

  /** …or by employee code (either identifies the employee). */
  @IsOptional()
  @IsString()
  employeeCode?: string;

  /** Optional explicit 4–6 digit PIN; omitted → server generates one. */
  @IsOptional()
  @IsString()
  pin?: string;
}
