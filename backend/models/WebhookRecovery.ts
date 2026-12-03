import mongoose from 'mongoose';

export default mongoose.model('WebhookRecovery', new mongoose.Schema({
  _id: String,
  nextAllowedAt: { type: Date, required: true, default: () => new Date(0) },
  startedAt: Date,
  action: { type: String, enum: ['register', 'redeploy'] },
}));
