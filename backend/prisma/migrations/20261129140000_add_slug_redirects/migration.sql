-- CreateTable
CREATE TABLE `slug_redirects` (
    `id` VARCHAR(191) NOT NULL,
    `entityType` ENUM('PRODUCT', 'CATEGORY', 'BRAND', 'TAG') NOT NULL,
    `oldSlug` VARCHAR(191) NOT NULL,
    `targetId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `slug_redirects_entityType_targetId_idx`(`entityType`, `targetId`),
    UNIQUE INDEX `slug_redirects_entityType_oldSlug_key`(`entityType`, `oldSlug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

