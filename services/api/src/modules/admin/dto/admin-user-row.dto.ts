import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** One row of the admin users overview. */
export class AdminUserRowDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional()
  name!: string | null;

  @ApiProperty()
  email!: string;

  @ApiProperty({ description: 'Whether the user created a salon yet' })
  hasSalon!: boolean;

  @ApiProperty({ description: 'Whether an Instagram account is connected' })
  instagramConnected!: boolean;

  @ApiPropertyOptional({ description: 'Connected Instagram @handle, if any' })
  instagramHandle!: string | null;

  @ApiProperty({ description: 'True once onboarding is fully completed' })
  onboardingComplete!: boolean;

  @ApiProperty({ description: 'Current onboarding wizard step (0-based) when not complete' })
  onboardingStep!: number;

  @ApiProperty({ description: 'Number of services in the salon catalog' })
  serviceCount!: number;

  @ApiPropertyOptional({ description: 'Most relevant Stripe subscription status, if any' })
  subscriptionStatus!: string | null;

  @ApiProperty({ enum: ['USER', 'ADMIN'] })
  role!: string;

  @ApiProperty({ description: 'Account creation timestamp (ISO)' })
  createdAt!: string;
}
