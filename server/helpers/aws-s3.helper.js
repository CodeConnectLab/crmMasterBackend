

const AWS = require('aws-sdk');
const s3 = new AWS.S3({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION
});

const uploadToS3 = async (file, folder = 'geo-locations') => {
  try {
    const fileName = `${folder}/${Date.now()}-${file.originalname}`;
    
    const params = {
      Bucket: process.env.MY_BUCKET_NAME,
      Key: fileName,
      Body: file.buffer,
      ContentType: file.mimetype,
      // ACL: 'public-read'
    };

    const uploadResult = await s3.upload(params).promise();
    return {
      url: uploadResult.Location,
      key: uploadResult.Key
    };
  } catch (error) {
    console.error('S3 Upload Error:', error);
    throw new Error('Failed to upload file to S3');
  }
};

/**
 * Short-lived signed GET URL for a private object (recordings playback).
 */
const getPresignedUrl = (key, expirySec = 300) => {
  return s3.getSignedUrl('getObject', {
    Bucket: process.env.MY_BUCKET_NAME,
    Key: key,
    Expires: expirySec
  });
};

/**
 * Delete up to 1000 objects from S3 in one call (S3's per-request limit).
 * Returns the keys S3 reported errors for (empty array = all deleted).
 */
const deleteFromS3 = async (keys) => {
  if (!keys || keys.length === 0) return { errors: [] };
  try {
    const result = await s3
      .deleteObjects({
        Bucket: process.env.MY_BUCKET_NAME,
        Delete: {
          Objects: keys.slice(0, 1000).map((Key) => ({ Key })),
          Quiet: true
        }
      })
      .promise();
    return { errors: result.Errors || [] };
  } catch (error) {
    console.error('S3 Delete Error:', error);
    throw new Error('Failed to delete files from S3');
  }
};

module.exports = { uploadToS3, deleteFromS3, getPresignedUrl };