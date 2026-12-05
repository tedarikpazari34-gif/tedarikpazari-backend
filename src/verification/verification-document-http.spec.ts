import { Test } from '@nestjs/testing';
import {
  INestApplication,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';
import { AdminController } from '../admin/admin.controller';
import { AdminService } from '../admin/admin.service';
import { ProductRevisionService } from '../product/product-revision.service';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../common/guards/admin.guard';

const request = require('supertest');

describe('Verification document HTTP authorization', () => {
  let app: INestApplication;
  let db: any;
  let storage: any;
  let oldCloudName: string | undefined;

  const record = {
    id: 'request-1',
    companyId: 'seller-a',
    publicId:
      'tedarik-pazari-platform/verification-documents/document-1.pdf',
    documentUrl:
      'https://res.cloudinary.com/testcloud/raw/authenticated/v123/' +
      'tedarik-pazari-platform/verification-documents/document-1.pdf',
  };

  beforeAll(async () => {
    oldCloudName = process.env.CLOUDINARY_CLOUD_NAME;
    process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';

    db = {
      verificationRequest: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.id === record.id &&
          where.companyId === record.companyId ? record : null,
        ),
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === record.id ? record : null,
        ),
      },
    };

    storage = {
      createVerificationDocumentDownloadUrl: jest.fn(() => ({
        url: 'https://res.cloudinary.com/testcloud/signed-document',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      })),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [VerificationController, AdminController],
      providers: [
        VerificationService,
        { provide: PrismaService, useValue: db },
        { provide: CloudinaryService, useValue: storage },
        { provide: AdminService, useValue: {} },
        { provide: ProductRevisionService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: any) {
          const req = context.switchToHttp().getRequest();
          const identity = req.headers['x-test-identity'];

          if (identity === 'seller-a' || identity === 'seller-b') {
            req.user = {
              role: 'SELLER',
              companyId: identity,
            };
            return true;
          }

          if (identity === 'admin') {
            req.user = {
              role: 'ADMIN',
              companyId: 'platform',
            };
            return true;
          }

          throw new UnauthorizedException();
        },
      })
      .overrideGuard(AdminGuard)
      .useValue({
        canActivate(context: any) {
          const req = context.switchToHttp().getRequest();
          return req.user?.role === 'ADMIN';
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (oldCloudName === undefined) {
      delete process.env.CLOUDINARY_CLOUD_NAME;
    } else {
      process.env.CLOUDINARY_CLOUD_NAME = oldCloudName;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const sellerPath =
    '/api/verification/mine/request-1/document-access';

  const adminPath =
    '/api/admin/verification-requests/request-1/document-access';

  it('requires authentication for seller documents', async () => {
    await request(app.getHttpServer())
      .get(sellerPath)
      .expect(401);
  });

  it('requires authentication for admin documents', async () => {
    await request(app.getHttpServer())
      .get(adminPath)
      .expect(401);
  });

  it('allows the owning seller to access their document', async () => {
    const response = await request(app.getHttpServer())
      .get(sellerPath)
      .set('x-test-identity', 'seller-a')
      .expect(200);

    expect(response.body.url).toContain('signed-document');
    expect(db.verificationRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'request-1', companyId: 'seller-a' },
      }),
    );
  });

  it('hides a document from another company', async () => {
    await request(app.getHttpServer())
      .get(sellerPath)
      .set('x-test-identity', 'seller-b')
      .expect(404);

    expect(storage.createVerificationDocumentDownloadUrl)
      .not.toHaveBeenCalled();
  });

  it('blocks sellers from the admin document endpoint', async () => {
    await request(app.getHttpServer())
      .get(adminPath)
      .set('x-test-identity', 'seller-a')
      .expect(403);

    expect(db.verificationRequest.findUnique)
      .not.toHaveBeenCalled();
  });

  it('allows an administrator through the admin endpoint', async () => {
    const response = await request(app.getHttpServer())
      .get(adminPath)
      .set('x-test-identity', 'admin')
      .expect(200);

    expect(response.body.url).toContain('signed-document');
  });

  it('has JWT and admin guards on the admin route', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AdminController.prototype.verificationDocumentAccess,
    ) || [];

    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(AdminGuard);
  });

  it('has JWT protection on the seller controller', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      VerificationController,
    ) || [];

    expect(guards).toContain(JwtAuthGuard);
  });
});
