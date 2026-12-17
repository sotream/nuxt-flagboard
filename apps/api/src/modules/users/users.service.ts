import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { Role } from '../../common/enums/role.enum.js';
import { isUniqueViolation } from '../../common/utils/db-errors.js';
import { hashPassword } from '../../common/utils/password.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditAction } from '../audit/audit.types.js';
import { DEFAULT_USERS_PAGE_SIZE } from './dto/list-users.query.js';
import type { ListUsersQuery } from './dto/list-users.query.js';
import { User } from './entities/user.entity.js';

export interface PublicUser {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
}

export interface UsersPage {
  items: PublicUser[];
  /** Pass as `cursor` to get the next page; null on the last page. */
  nextCursor: string | null;
}

interface Actor {
  id: string;
  email: string;
}

const toPublic = (user: User): PublicUser => ({
  id: user.id,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

/** What an audit row says about the account it is about. Never the password hash. */
const describe = (user: User, role: Role = user.role): object => ({
  userId: user.id,
  email: user.email,
  role,
});

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email: email.trim().toLowerCase() } });
  }

  findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  /** Ordered by email (unique), so keyset paging on the email of the cursor's user is stable. */
  async list(query: ListUsersQuery): Promise<UsersPage> {
    const limit = query.limit ?? DEFAULT_USERS_PAGE_SIZE;
    const builder = this.users.createQueryBuilder('user').orderBy('user.email', 'ASC');
    if (query.cursor) {
      const cursor = await this.findById(query.cursor);
      if (!cursor) {
        throw new BadRequestException('Invalid cursor');
      }
      builder.where('user.email > :email', { email: cursor.email });
    }
    const rows = await builder.take(limit + 1).getMany();
    const items = rows.slice(0, limit);
    return {
      items: items.map(toPublic),
      nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null,
    };
  }

  /** Creates a viewer. Admins come from the seed, never from a request. */
  async createViewer(email: string, password: string, actor: Actor): Promise<PublicUser> {
    const passwordHash = await hashPassword(password);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const user = await manager.save(User, {
          email: email.trim().toLowerCase(),
          passwordHash,
          role: Role.Viewer,
        });
        await this.record(manager, actor, 'user.created', { after: describe(user) });
        return toPublic(user);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A user with this email already exists');
      }
      throw error;
    }
  }

  /**
   * The new role reaches the person when their access token expires (it carries the role); the next refresh
   * reads the stored role. Nobody changes their own role, so an admin cannot lock themselves out or hide a change.
   */
  async changeRole(id: string, role: Role, actor: Actor): Promise<PublicUser> {
    this.assertNotSelf(id, actor, 'You cannot change your own role');
    return this.dataSource.transaction(async (manager) => {
      const user = await this.lockTarget(manager, id);
      if (user.role === role) {
        return toPublic(user);
      }
      if (user.role === Role.Admin) {
        await this.assertAnotherAdminRemains(manager, user.id);
      }
      await manager.update(User, { id }, { role });
      await this.record(manager, actor, 'user.role_changed', {
        before: describe(user),
        after: describe(user, role),
      });
      return toPublic({ ...user, role });
    });
  }

  /** The account's refresh tokens go with it (foreign key cascade); its audit rows stay, with the email. */
  async remove(id: string, actor: Actor): Promise<void> {
    this.assertNotSelf(id, actor, 'You cannot remove your own account');
    await this.dataSource.transaction(async (manager) => {
      const user = await this.lockTarget(manager, id);
      if (user.role === Role.Admin) {
        await this.assertAnotherAdminRemains(manager, user.id);
      }
      await this.record(manager, actor, 'user.deleted', { before: describe(user) });
      await manager.delete(User, { id });
    });
  }

  private assertNotSelf(id: string, actor: Actor, message: string): void {
    if (id === actor.id) {
      throw new BadRequestException(message);
    }
  }

  /**
   * Locks every admin row (in id order, so two requests cannot deadlock), then the target. Two admins who demote
   * or remove each other at the same moment queue up here, and the second one sees the first one's result.
   */
  private async lockTarget(manager: EntityManager, id: string): Promise<User> {
    await manager
      .createQueryBuilder(User, 'admin')
      .select('admin.id')
      .where('admin.role = :role', { role: Role.Admin })
      .orderBy('admin.id')
      .setLock('pessimistic_write')
      .getMany();
    const user = await manager.findOne(User, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  private async assertAnotherAdminRemains(manager: EntityManager, targetId: string): Promise<void> {
    const others = await manager
      .createQueryBuilder(User, 'admin')
      .where('admin.role = :role AND admin.id <> :targetId', { role: Role.Admin, targetId })
      .getCount();
    if (others === 0) {
      throw new ConflictException('This is the last admin; there must always be one');
    }
  }

  private record(
    manager: EntityManager,
    actor: Actor,
    action: AuditAction,
    change: { before?: object; after?: object },
  ): Promise<void> {
    return this.audit.record(manager, { projectId: null, actor, action, ...change });
  }
}
