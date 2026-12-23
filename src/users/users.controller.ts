import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { ChangeRoleDto, CreateUserDto, ResetPasswordDto, UpdateDto, UserQueryDto } from './DTO/user.dto.js';
import { UsersService } from './users.service.js';

@RequirePermissions('users.manage')
@Controller('users')
export class UsersController {
  constructor(private readonly userService: UsersService) {}

  @Get()
  list(@Query() q: UserQueryDto) {
    return this.userService.list(q);
  }

  @Get(':id')
  getUser(@Param('id', ParseUUIDPipe) id: string) {
    return this.userService.getUser(id);
  }

  @Post()
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateUserDto) {
    return this.userService.create(actor, dto);
  }

  @Patch(':id')
  updateUser(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDto) {
    return this.userService.updateUser(actor, id, dto);
  }

  @Patch(':id/role')
  changeRole(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeRoleDto) {
    return this.userService.changeRole(actor, id, dto);
  }

  @Post(':id/reset-password')
  resetPassword(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResetPasswordDto,
  ) {
    return this.userService.resetPassword(actor, id, dto);
  }

  @Delete(':id')
  deleteUser(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.userService.deleteUser(actor, id);
  }
}
