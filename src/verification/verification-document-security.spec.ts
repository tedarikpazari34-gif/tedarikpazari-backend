import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { VerificationService } from './verification.service';

jest.mock('cloudinary', () => ({
  v2: {
    config: jest.fn(),
    uploader: { destroy: jest.fn() },
    utils: { private_download_url: jest.fn() },
  },
}));

describe('Verification document security', () => {
  let db: any;
  let storage: any;
  let service: VerificationService;

  const pdf = () => ({
    buffer: Buffer.from('%PDF-1.7\nTest document'),
    mimetype: 'application/pdf',
    originalname: 'document.pdf',
  } as Express.Multer.File);

  beforeEach(() => {
    jest.clearAllMocks();

    db = {
      verificationRequest: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
      },
    };

    storage = {
      uploadBuffer: jest.fn(),
      deleteOrphanVerificationDocument: jest.fn(),
      createVerificationDocumentDownloadUrl: jest.fn(),
    };

    storage.uploadBuffer.mockImplementation(
      async (_buffer: Buffer, options: any) => ({
        public_id: `${options.folder}/${options.public_id}`,
        resource_type: options.resource_type,
        type: options.type,
        secure_url: 'https://res.cloudinary.com/test/private-document',
      }),
    );

    service = new VerificationService(db, storage);
  });

  it('cleans a new unreferenced file after DB failure', async () => {
    db.verificationRequest.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    db.verificationRequest.create.mockRejectedValue(
      new Error('Database write failed'),
    );

    await expect(
      service.submitWithFile('seller-1', pdf(), {}),
    ).rejects.toThrow('Database write failed');

    expect(storage.deleteOrphanVerificationDocument)
      .toHaveBeenCalledTimes(1);

    expect(storage.deleteOrphanVerificationDocument)
      .toHaveBeenCalledWith(
        expect.stringMatching(
          /^tedarik-pazari-platform\/verification-documents\/.+\.pdf$/,
        ),
        'raw',
      );
  });

  it('never deletes a file already referenced by a record', async () => {
    db.verificationRequest.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'saved-request' });

    db.verificationRequest.create.mockRejectedValue(
      new Error('Database write failed'),
    );

    await expect(
      service.submitWithFile('seller-1', pdf(), {}),
    ).rejects.toThrow('Database write failed');

    expect(storage.deleteOrphanVerificationDocument)
      .not.toHaveBeenCalled();
  });

  it('never deletes when the ownership lookup fails', async () => {
    db.verificationRequest.findFirst
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('Lookup unavailable'));

    db.verificationRequest.create.mockRejectedValue(
      new Error('Database write failed'),
    );

    const log = jest.spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      await expect(
        service.submitWithFile('seller-1', pdf(), {}),
      ).rejects.toThrow('Database write failed');
    } finally {
      log.mockRestore();
    }

    expect(storage.deleteOrphanVerificationDocument)
      .not.toHaveBeenCalled();
  });

  it('does not clean a successfully saved document', async () => {
    db.verificationRequest.findFirst.mockResolvedValue(null);
    db.verificationRequest.create.mockResolvedValue({
      id: 'request-1',
      status: 'PENDING',
    });

    const result = await service.submitWithFile(
      'seller-1', pdf(), {},
    );

    expect(result.id).toBe('request-1');
    expect(storage.deleteOrphanVerificationDocument)
      .not.toHaveBeenCalled();
  });

  it('restricts seller document lookup to their company', async () => {
    db.verificationRequest.findFirst.mockResolvedValue(null);

    await expect(
      service.getOwnDocumentRecord('seller-2', 'request-1'),
    ).rejects.toThrow();

    expect(db.verificationRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'request-1',
          companyId: 'seller-2',
        },
      }),
    );
  });

  it('rejects unrelated document cleanup references', async () => {
    const cloud = new CloudinaryService();
    const destroy = cloudinary.uploader.destroy as jest.Mock;

    await expect(
      cloud.deleteOrphanVerificationDocument(
        'tedarik-pazari-platform/invoices/invoice-1',
        'raw',
      ),
    ).rejects.toThrow();

    expect(destroy).not.toHaveBeenCalled();
  });

  it('cleans only a valid authenticated document reference', async () => {
    const cloud = new CloudinaryService();
    const destroy = cloudinary.uploader.destroy as jest.Mock;
    destroy.mockResolvedValue({ result: 'ok' });

    const id =
      'tedarik-pazari-platform/verification-documents/' +
      '11111111-1111-4111-8111-111111111111.pdf';

    await cloud.deleteOrphanVerificationDocument(id, 'raw');

    expect(destroy).toHaveBeenCalledWith(id, {
      resource_type: 'raw',
      type: 'authenticated',
      invalidate: true,
    });
  });
});
