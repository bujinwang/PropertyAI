import { Request, Response, NextFunction } from 'express';
import { uploadListingImage } from './imageController';
import imageService from '../services/imageService';
import { prisma } from '../utils/dbManager';

// The controller reads the image service and Prisma client it uses at import
// time, so both modules are mocked here — otherwise this suite would hit the
// real database and the real (Sharp/console) image pipeline.
jest.mock('../services/imageService', () => ({
  __esModule: true,
  default: { enhanceAndOptimize: jest.fn() },
}));

jest.mock('../utils/dbManager', () => ({
  prisma: {
    rentalImage: { create: jest.fn() },
  },
}));

describe('Image Controller', () => {
  let mockRequest: Partial<Request>;
  let mockResponse: Partial<Response>;
  let responseJson: jest.Mock;
  let responseStatus: jest.Mock;
  let next: jest.Mock;

  const enhanceAndOptimize = imageService.enhanceAndOptimize as jest.Mock;
  const createRentalImage = prisma.rentalImage.create as unknown as jest.Mock;

  beforeEach(() => {
    responseJson = jest.fn().mockReturnThis();
    responseStatus = jest.fn().mockReturnValue({ json: responseJson });
    next = jest.fn();

    mockRequest = {
      params: {},
      query: {},
    };

    mockResponse = {
      status: responseStatus,
      json: responseJson,
    };
  });

  describe('uploadListingImage', () => {
    it('should return 400 if no files are uploaded', async () => {
      // Arrange: multer puts the single file on `req.file`.
      mockRequest.params = { rentalId: '1' };

      // Act
      await uploadListingImage(
        mockRequest as Request,
        mockResponse as Response,
        next as NextFunction
      );

      // Assert: the controller delegates the 400 to the error middleware.
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 400, message: 'No image file provided' })
      );
      expect(responseStatus).not.toHaveBeenCalled();
      expect(createRentalImage).not.toHaveBeenCalled();
    });

    it('should successfully upload property images', async () => {
      // Arrange
      const mockFile = {
        fieldname: 'image',
        filename: 'test1.jpg',
        originalname: 'original1.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        path: '/path/to/file1.jpg',
      };
      mockRequest.file = mockFile as Express.Multer.File;
      mockRequest.params = { rentalId: '1' };
      mockRequest.query = { featured: 'true' };

      const optimizedImage = {
        filename: 'test1.jpg',
        url: '/uploads/test1.jpg',
        cdnUrl: 'https://cdn.test.com/test1.jpg',
      };
      enhanceAndOptimize.mockResolvedValue(optimizedImage);

      const createdImage = {
        id: 1,
        rentalId: '1',
        filename: 'test1.jpg',
        originalFilename: 'original1.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        url: '/uploads/test1.jpg',
        cdnUrl: 'https://cdn.test.com/test1.jpg',
        isFeatured: true,
      };
      createRentalImage.mockResolvedValue(createdImage);

      // Act
      await uploadListingImage(
        mockRequest as Request,
        mockResponse as Response,
        next as NextFunction
      );

      // Assert
      expect(enhanceAndOptimize).toHaveBeenCalledWith(mockFile);
      expect(createRentalImage).toHaveBeenCalledWith({
        data: {
          rentalId: '1',
          filename: 'test1.jpg',
          originalFilename: 'original1.jpg',
          mimetype: 'image/jpeg',
          size: 1024,
          url: '/uploads/test1.jpg',
          cdnUrl: 'https://cdn.test.com/test1.jpg',
          isFeatured: true,
        },
      });
      expect(responseStatus).toHaveBeenCalledWith(201);
      expect(responseJson).toHaveBeenCalledWith({
        status: 'success',
        message: 'Image uploaded successfully',
        data: createdImage,
      });
      expect(next).not.toHaveBeenCalled();
    });

    // This replaces a test for `getPropertyImages`, a handler that has never
    // existed on this controller at any commit (it only ever exported
    // `uploadListingImage`); the old test had no act step and asserted on mocks
    // that were never called. This covers the controller's real catch path.
    it('should forward image processing errors to the error middleware', async () => {
      // Arrange
      mockRequest.file = {
        filename: 'bad.jpg',
        originalname: 'bad.jpg',
        mimetype: 'image/jpeg',
        size: 10,
      } as Express.Multer.File;
      mockRequest.params = { rentalId: '1' };

      const failure = new Error('optimization failed');
      enhanceAndOptimize.mockRejectedValue(failure);

      // Act
      await uploadListingImage(
        mockRequest as Request,
        mockResponse as Response,
        next as NextFunction
      );

      // Assert
      expect(next).toHaveBeenCalledWith(failure);
      expect(responseStatus).not.toHaveBeenCalled();
      expect(createRentalImage).not.toHaveBeenCalled();
    });
  });
});
