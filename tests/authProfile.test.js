const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const User = require('../src/models/User.model');
const Property = require('../src/models/Property.model');
const { Policy } = require('../src/models/Policy.model');
const { updateProfile, changePassword } = require('../src/controllers/authController');
const { updateProperty } = require('../src/controllers/propertyController');

const createMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

describe('account settings and property archive guards', () => {
  const originalUserFindById = User.findById;
  const originalPropertyFindOne = Property.findOne;
  const originalPolicyExists = Policy.exists;

  afterEach(() => {
    User.findById = originalUserFindById;
    Property.findOne = originalPropertyFindOne;
    Policy.exists = originalPolicyExists;
  });

  it('updates logged-in user profile fields cleanly', async () => {
    const fakeUser = {
      _id: 'user-1',
      fullName: 'Old Name',
      phoneNumber: '',
      countryCode: 'IN',
      save: async () => {},
    };
    User.findById = () => ({ select: async () => fakeUser });

    const req = {
      user: { _id: 'user-1' },
      body: { fullName: '  Rohan Sharma ', phoneNumber: '+91 9876543210', countryCode: 'in' },
    };
    const res = createMockRes();

    await updateProfile(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(fakeUser.fullName, 'Rohan Sharma');
    assert.equal(fakeUser.phoneNumber, '+91 9876543210');
    assert.equal(fakeUser.countryCode, 'IN');
  });

  it('verifies current password before updating passwordHash', async () => {
    const oldHash = await bcrypt.hash('oldpass123', 4);
    const fakeUser = {
      _id: 'user-1',
      passwordHash: oldHash,
      save: async () => {},
    };
    User.findById = async () => fakeUser;

    const badReq = {
      user: { _id: 'user-1' },
      body: { currentPassword: 'wrongpassword', newPassword: 'newpassword123' },
    };
    const badRes = createMockRes();
    await changePassword(badReq, badRes);
    assert.equal(badRes.statusCode, 400);

    const goodReq = {
      user: { _id: 'user-1' },
      body: { currentPassword: 'oldpass123', newPassword: 'newpassword123' },
    };
    const goodRes = createMockRes();
    await changePassword(goodReq, goodRes);
    assert.equal(goodRes.statusCode, 200);
    assert.equal(await bcrypt.compare('newpassword123', fakeUser.passwordHash), true);
  });

  it('blocks archiving a property when an Active paid policy is in progress', async () => {
    Property.findOne = async () => ({
      _id: '507f1f77bcf86cd799439011',
      hostId: '507f1f77bcf86cd799439012',
      title: 'Nandu PG',
      propertyType: 'House',
      hasPoolOrJacuzzi: false,
      estimatedContentsValue: 10000,
      coverageTier: 'Standard',
      status: 'Active_Monitoring',
      calendarFeeds: [{ _id: 'f1' }],
    });
    Policy.exists = async () => ({ _id: 'pol-active' });

    const req = {
      params: { id: '507f1f77bcf86cd799439011' },
      user: { _id: '507f1f77bcf86cd799439012' },
      body: { status: 'Archived' },
    };
    const res = createMockRes();

    await updateProperty(req, res);

    assert.equal(res.statusCode, 409);
    assert.match(res.body.message, /Active paid policy/i);
  });
});
