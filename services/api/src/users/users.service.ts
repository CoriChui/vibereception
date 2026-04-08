import { Injectable } from '@nestjs/common';
import { User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Find a user by their unique ID. */
  async findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /** Find a user by email address. */
  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  /** Find a user by their Google account ID. */
  async findByGoogleId(googleId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { googleId } });
  }

  /** Find a user by their Instagram user ID. */
  async findByInstagramUserId(instagramUserId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { instagramUserId } });
  }

  /** Create a new user from Google OAuth data. */
  async create(data: {
    email: string;
    name: string | null;
    avatarUrl: string | null;
    googleId: string;
  }): Promise<User> {
    return this.prisma.user.create({ data });
  }

  /** Create a new user from Instagram OAuth data. */
  async createWithInstagram(data: {
    email: string;
    name: string | null;
    avatarUrl: string | null;
    instagramUserId: string;
  }): Promise<User> {
    return this.prisma.user.create({ data });
  }

  /** Create a new user with email and password. */
  async createWithPassword(data: {
    email: string;
    name: string | null;
    passwordHash: string;
  }): Promise<User> {
    return this.prisma.user.create({ data });
  }
}
