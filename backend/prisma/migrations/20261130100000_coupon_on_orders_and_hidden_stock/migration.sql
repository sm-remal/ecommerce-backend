-- AlterTable
ALTER TABLE `products` MODIFY `stockStatus` ENUM('AVAILABLE', 'LOW_STOCK', 'OUT_OF_STOCK', 'COMING_SOON', 'HIDDEN') NOT NULL DEFAULT 'AVAILABLE';

-- AlterTable
ALTER TABLE `order_requests` ADD COLUMN `couponCode` VARCHAR(80) NULL,
    ADD COLUMN `couponId` VARCHAR(191) NULL,
    ADD COLUMN `discountAmount` DECIMAL(10, 2) NULL,
    ADD COLUMN `subtotal` DECIMAL(10, 2) NULL;

-- CreateIndex
CREATE INDEX `order_requests_couponId_idx` ON `order_requests`(`couponId`);

-- AddForeignKey
ALTER TABLE `order_requests` ADD CONSTRAINT `order_requests_couponId_fkey` FOREIGN KEY (`couponId`) REFERENCES `coupons`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: orders created before coupons had no discount, so their
-- subtotal equals the total that was already stored.
UPDATE `order_requests` SET `subtotal` = `estimatedTotal` WHERE `subtotal` IS NULL;
