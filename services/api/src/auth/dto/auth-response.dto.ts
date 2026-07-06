import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AuthUserSubscriptionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  cancelAtPeriodEnd!: boolean;

  @ApiProperty()
  currentPeriodEnd!: string;

  @ApiPropertyOptional()
  cancelAt!: string | null;

  @ApiProperty()
  status!: string;

  @ApiPropertyOptional()
  trialStart!: string | null;

  @ApiPropertyOptional()
  trialEnd!: string | null;
}

export class AuthUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiPropertyOptional()
  name!: string | null;

  @ApiPropertyOptional()
  avatarUrl!: string | null;

  @ApiProperty()
  role!: string;

  @ApiProperty({ description: 'UI language preference: en | ru | uz' })
  locale!: string;

  @ApiProperty()
  activeSubscriptionCount!: number;

  @ApiProperty({ type: [AuthUserSubscriptionDto] })
  subscriptions!: AuthUserSubscriptionDto[];
}

export class AuthResponseDto {
  @ApiProperty()
  token!: string;

  @ApiProperty({ type: AuthUserDto })
  user!: AuthUserDto;

  @ApiProperty()
  isNewUser!: boolean;

  @ApiPropertyOptional()
  metaEventId?: string | null;
}
