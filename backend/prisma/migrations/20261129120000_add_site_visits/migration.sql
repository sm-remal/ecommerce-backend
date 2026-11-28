-- CreateTable
CREATE TABLE `site_visits` (
    `id` VARCHAR(191) NOT NULL,
    `visitorId` VARCHAR(64) NOT NULL,
    `visitDate` DATE NOT NULL,
    `pageViews` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `site_visits_visitDate_idx`(`visitDate`),
    UNIQUE INDEX `site_visits_visitorId_visitDate_key`(`visitorId`, `visitDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

