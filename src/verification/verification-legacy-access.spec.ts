import { VerificationService } from './verification.service';

describe('Legacy verification document access', () => {
  const oldCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  let db: any;
  let cloud: any;
  let service: VerificationService;

  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';

    db = {
      verificationRequest: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
    };

    cloud = {
      createVerificationDocumentDownloadUrl: jest.fn(() => ({
        url: 'https://res.cloudinary.com/testcloud/signed',
        expiresAt: new Date().toISOString(),
      })),
    };

    service = new VerificationService(db, cloud);
  });

  afterEach(() => {
    if (oldCloudName === undefined) {
      delete process.env.CLOUDINARY_CLOUD_NAME;
    } else {
      process.env.CLOUDINARY_CLOUD_NAME = oldCloudName;
    }
  });

  const prefix = 'tedarik-pazari-platform/verification-documents/';

  it('does not sign legacy image/upload PDF records', async () => {
    db.verificationRequest.findUnique.mockResolvedValue({
      id: 'legacy-1',
      companyId: 'company-1',
      publicId: prefix + 'legacy-document',
      documentUrl:
        'https://res.cloudinary.com/testcloud/image/upload/' +
        'v123/' + prefix + 'legacy-document.pdf',
    });

    await expect(
      service.getAdminDocumentAccess('legacy-1'),
    ).rejects.toThrow('Belgeye guvenli erisim saglanamadi');

    expect(cloud.createVerificationDocumentDownloadUrl)
      .not.toHaveBeenCalled();
  });

  it('does not disclose old documents through seller access', async () => {
    db.verificationRequest.findFirst.mockResolvedValue({
      id: 'legacy-2',
      companyId: 'company-1',
      publicId: prefix + 'old-document',
      documentUrl:
        'https://res.cloudinary.com/testcloud/image/upload/' +
        'v123/' + prefix + 'old-document.pdf',
    });

    await expect(
      service.getOwnDocumentAccess('company-1', 'legacy-2'),
    ).rejects.toThrow();

    expect(cloud.createVerificationDocumentDownloadUrl)
      .not.toHaveBeenCalled();
  });

  it('allows a correctly referenced authenticated PDF', async () => {
    const id = prefix + 'new-document.pdf';

    db.verificationRequest.findUnique.mockResolvedValue({
      id: 'new-1',
      companyId: 'company-1',
      publicId: id,
      documentUrl:
        'https://res.cloudinary.com/testcloud/raw/authenticated/' +
        'v123/' + id,
    });

    const result = await service.getAdminDocumentAccess('new-1');

    expect(result.url).toContain('/signed');
    expect(cloud.createVerificationDocumentDownloadUrl)
      .toHaveBeenCalledWith(id, 'raw', 'pdf');
  });

  it('rejects mismatched Cloudinary environments', async () => {
    db.verificationRequest.findUnique.mockResolvedValue({
      id: 'unsafe-1',
      companyId: 'company-1',
      publicId: prefix + 'document.pdf',
      documentUrl:
        'https://res.cloudinary.com/othercloud/raw/authenticated/' +
        'v123/' + prefix + 'document.pdf',
    });

    await expect(
      service.getAdminDocumentAccess('unsafe-1'),
    ).rejects.toThrow();

    expect(cloud.createVerificationDocumentDownloadUrl)
      .not.toHaveBeenCalled();
  });
});
